'use strict';

/**
 * DIAGNOSTIC ONLY — Non-enforcing shadow authorization observer middleware.
 *
 * IMPORTANT: This module never enforces authorization and must never be treated as active
 * enforcement. Live request enforcement runs exclusively at the CAP service/action boundary via
 * `srv/auth/authorization/capEnforcer.js` and `AuthorizationEngine` (`mode: 'enforce'`).
 *
 * Observes HTTP outcomes (including pre-handler @requires / capEnforcer 401/403 rejections) via
 * res.once('finish') without modifying response status codes or headers, and tags OData $batch
 * requests explicitly so sub-request boundaries are never silently misrepresented as evaluated.
 */

const { recordAuditEvent } = require('../../authorization/audit/authorizationAudit');

const DEFAULT_ODATA_SERVICE_SLUGS = Object.freeze({
  'purchase-order': 'PurchaseOrderService',
  'sales-inquiry': 'SalesInquiryService',
  'sales-order': 'SalesOrderService',
  'outbound-delivery': 'OutboundDeliveryService',
  'customer-invoice': 'CustomerInvoiceService',
  'customer-return': 'CustomerReturnService',
  'ai': 'AIService',
  'handling-unit': 'HandlingUnitService',
  'packing-instruction': 'PackingInstructionService',
  'quarantine-label': 'QuarantineLabelService',
  'mib-label': 'MibLabelService',
  'user-management': 'UserManagementService',
  'authorization': 'AuthorizationService',
  'sap-logs': 'SapLogsService',
  'maintenance-order': 'MaintenanceOrderService',
  'notification': 'MaintenanceNotificationService',
  'maintenance': 'MaintenanceService',
  'auth': 'AuthService'
});

function _methodToOperation(method) {
  const m = String(method || 'GET').toUpperCase();
  if (m === 'GET' || m === 'HEAD') return 'read';
  return 'execute';
}

function _stripQueryAndEntityKey(segment) {
  if (!segment) return '';
  const withoutQuery = segment.split('?')[0];
  const parenIdx = withoutQuery.indexOf('(');
  return (parenIdx >= 0 ? withoutQuery.slice(0, parenIdx) : withoutQuery).trim();
}

/**
 * Parses an Express/OData request into a target resource and operation.
 *
 * @param {object} req
 * @param {object} [serviceSlugMap]
 * @returns {{ resource: string|null, serviceName: string|null, memberName: string|null, operation: 'read'|'execute', isBatch: boolean }}
 */
function extractRequestTarget(req, serviceSlugMap = DEFAULT_ODATA_SERVICE_SLUGS) {
  const rawUrl = String((req && (req.originalUrl || req.url || req.path)) || '');
  const pathOnly = rawUrl.split('?')[0];
  const operation = _methodToOperation(req && req.method);

  const match = pathOnly.match(/^\/odata\/v4\/([^/]+)(?:\/([^/]+))?/);
  if (!match) {
    return {
      resource: null,
      serviceName: null,
      memberName: null,
      operation,
      isBatch: false
    };
  }

  const slug = match[1];
  const rawMember = match[2] || '';
  if (rawMember === '$batch') {
    return {
      resource: serviceSlugMap[slug] || slug,
      serviceName: serviceSlugMap[slug] || slug,
      memberName: '$batch',
      operation: 'execute',
      isBatch: true
    };
  }

  const serviceName = serviceSlugMap[slug] || slug;
  const memberName = _stripQueryAndEntityKey(rawMember);

  if (!memberName || memberName.startsWith('$')) {
    return {
      resource: serviceName,
      serviceName,
      memberName: memberName || null,
      operation,
      isBatch: false
    };
  }

  const resource = operation === 'execute' ? `${serviceName}.${memberName}` : serviceName;
  return {
    resource,
    serviceName,
    memberName,
    operation,
    isBatch: false
  };
}

/**
 * Evaluates a CAP service event in shadow mode without blocking or changing req/res flow.
 *
 * @param {object} params
 * @returns {Promise<object>}
 */
async function observeServiceOperation({
  engine,
  audit = recordAuditEvent,
  auditOptions = {},
  req,
  serviceName,
  memberName,
  operation = 'read',
  scopeRequests = [],
  legacyAllowed = true,
  recordAll = false
} = {}) {
  const resource = memberName && operation === 'execute' ? `${serviceName}.${memberName}` : serviceName;
  const evaluation = await engine.evaluate({
    req,
    resource,
    operation,
    scopeRequests,
    legacyAllowed
  });

  if (recordAll || evaluation.matched === false) {
    await audit(
      {
        channel: 'shadow',
        eventType: evaluation.matched === false ? 'mismatch' : 'decision',
        principalId: evaluation.identity.principalId,
        actor: evaluation.identity.runtimeIdentity,
        resource: evaluation.resource,
        operation: evaluation.operation,
        decision: evaluation.allowed ? 'ALLOW' : 'DENY',
        legacyDecision: legacyAllowed === null ? 'NOT_EVALUATED' : legacyAllowed ? 'ALLOW' : 'DENY',
        matched: evaluation.matched,
        reason: evaluation.reason,
        details: {
          evaluationStatus: evaluation.evaluationStatus,
          principalStatus: evaluation.identity.principalStatus,
          runtimeRoles: evaluation.runtimeRoles,
          dbRoles: evaluation.dbRoles
        }
      },
      auditOptions
    );
  }

  return evaluation;
}

/**
 * Creates a non-enforcing Express middleware that compares CAP @requires outcomes against the
 * authorization engine once the response finishes.
 *
 * @param {object} options
 * @param {object} options.engine - AuthorizationEngine instance
 * @param {Function} [options.audit]
 * @param {object} [options.auditOptions]
 * @param {object} [options.serviceMap]
 * @param {(req: object) => object|null} [options.resolveTarget]
 * @param {boolean} [options.enabled=true]
 * @param {boolean} [options.recordAll=false]
 * @returns {(req: object, res: object, next: Function) => void}
 */
function createShadowMiddleware({
  engine,
  audit = recordAuditEvent,
  auditOptions = {},
  serviceMap = DEFAULT_ODATA_SERVICE_SLUGS,
  resolveTarget,
  enabled = true,
  recordAll = false
} = {}) {
  return function shadowAuthorizationObserver(req, res, next) {
    if (!enabled || !engine) return next();

    const target = typeof resolveTarget === 'function'
      ? resolveTarget(req)
      : extractRequestTarget(req, serviceMap);

    if (!target || !target.resource) return next();

    if (typeof res?.once === 'function') {
      res.once('finish', () => {
        const legacyAllowed = res.statusCode !== 401 && res.statusCode !== 403;
        if (target.isBatch) {
          Promise.resolve(
            audit(
              {
                channel: 'shadow',
                eventType: 'decision',
                principalId: null,
                actor: req?.user?.id || null,
                resource: target.resource,
                operation: target.operation,
                decision: 'UNRESOLVED',
                legacyDecision: legacyAllowed ? 'ALLOW' : 'DENY',
                matched: null,
                reason: 'BATCH_SUBREQUESTS_OPAQUE',
                details: { statusCode: res.statusCode }
              },
              auditOptions
            )
          ).catch(() => {});
          return;
        }

        observeServiceOperation({
          engine,
          audit,
          auditOptions,
          req,
          serviceName: target.serviceName || target.resource,
          memberName: target.operation === 'execute' ? target.memberName : null,
          operation: target.operation,
          scopeRequests: target.scopeRequests || [],
          legacyAllowed,
          recordAll
        }).catch(() => {});
      });
    }

    return next();
  };
}

module.exports = {
  DEFAULT_ODATA_SERVICE_SLUGS,
  extractRequestTarget,
  observeServiceOperation,
  createShadowMiddleware
};
