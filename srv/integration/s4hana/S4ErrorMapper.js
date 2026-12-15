const { isSapOrigin } = require('./S4HttpErrors');

/**
 * S4ErrorMapper
 * Extracts and formats user-friendly error messages and maps them to semantic
 * HTTP status codes according to standard SAP error classifications.
 */

function _filterErrorDetails(details) {
    if (!Array.isArray(details) || details.length === 0) return [];

    const validDetails = details.filter(d =>
        d && d.message && typeof d.message === 'string' &&
        d.message.trim().length > 0 &&
        !d.message.startsWith('System error in backend')
    );

    // If explicit 'error' severity entries exist, focus on errors so benign warnings
    // (e.g. delivery date, price comparison, customer enhancements) do not obscure the blocking error.
    const errorDetails = validDetails.filter(d => d.severity === 'error');
    const targetDetails = errorDetails.length > 0 ? errorDetails : validDetails;

    const messages = targetDetails.map(d => d.message.trim());
    return [...new Set(messages)];
}

/**
 * Extracts descriptive error messages from S/4 Gateway error payloads.
 *
 * @param {Error|Object} error
 * @returns {string}
 */
function extractS4ErrorMessage(error) {
    if (!error) {
        return 'Unknown error occurred during S/4HANA operation';
    }

    // 1. Direct OData V2 JSON error response in error.response.data
    const odataError = error.response?.data?.error;
    if (odataError) {
        const messages = _filterErrorDetails(odataError.innererror?.errordetails);
        if (messages.length > 0) {
            return messages.join('; ');
        }

        if (odataError.message?.value) {
            return odataError.message.value;
        }
    }

    // 2. Embedded JSON within error.message (common in fetch/Cloud SDK exceptions)
    if (typeof error.message === 'string') {
        const jsonMatch = error.message.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
            try {
                const parsed = JSON.parse(jsonMatch[0]);
                const messages = _filterErrorDetails(parsed.error?.innererror?.errordetails);
                if (messages.length > 0) {
                    return messages.join('; ');
                }
                if (parsed.error?.message?.value) {
                    return parsed.error.message.value;
                }
            } catch (_e) {
                // Ignore parse errors, proceed to fallback
            }
        }
        // 3. Embedded XML within error.message (e.g. Gateway ABAP dumps / ST22)
        const xmlMsgMatch = error.message.match(/<message(?:[^>]*)>([\s\S]*?)<\/message>/i);
        if (xmlMsgMatch && xmlMsgMatch[1]) {
            const cleanMsg = xmlMsgMatch[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim();
            if (cleanMsg) {
                return cleanMsg;
            }
        }

        return error.message;
    }

    return String(error);
}

/**
 * Extracts error code from S/4 error payload if available.
 *
 * @param {Error|Object} error
 * @returns {string}
 */
function _extractErrorCode(error) {
    if (!error) return 'UNKNOWN';

    const odataError = error.response?.data?.error;
    if (odataError?.code) return odataError.code;

    if (error.code !== undefined && error.code !== null) return String(error.code);

    if (typeof error.message === 'string') {
        const jsonMatch = error.message.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
            try {
                const parsed = JSON.parse(jsonMatch[0]);
                if (parsed.error?.code) return String(parsed.error.code);
            } catch (_e) {
                // Ignore
            }
        }

        const xmlCodeMatch = error.message.match(/<code(?:[^>]*)>([\s\S]*?)<\/code>/i);
        if (xmlCodeMatch && xmlCodeMatch[1]) {
            return xmlCodeMatch[1].trim();
        }
    }

    return 'UNKNOWN';
}

/**
 * Shown when SAP answers HTTP 403 without a message of its own: SAP is reachable and accepted the user, but the
 * user's SAP roles do not allow this service or action (e.g. no S_SERVICE entry for the OData service).
 */
const SAP_NOT_AUTHORIZED_MESSAGE = 'SAP S/4HANA refused this request (HTTP 403): your SAP user is not authorized for this data or action. Ask your SAP administrator to assign the SAP role for it.';

/** SAP rejects a posting whose date lies outside the open periods (materials or FI period). */
const POSTING_PERIOD_CLOSED_REGEX = /Posting only possible in periods?\s+(.+?)\s+in company code\s+(\w+)/i;

/**
 * Maps an S/4HANA or Cloud SDK error into a semantic SAP error object:
 * - 400: Invalid user/business input format
 * - 401: Authentication failure
 * - 403: Authorization missing
 * - 404: Resource not found
 * - 409: Business conflict (e.g. document/vendor locked)
 * - 422: Business validation failure (e.g. invalid plant/quantity/vendor blocked)
 * - 502/503: S/4 integration or network unavailable
 * - 500: Actual internal application failure
 *
 * @param {Error|Object} error
 * @returns {{ status: number, message: string, code: string, details: Array<any>, sapOrigin: boolean }}
 */
function mapS4Error(error) {
    const mapped = _classifyS4Error(error);
    // Carried so a handler can tell SAP's refusal from the application's own (see srv/common/sapRequestError.js).
    if (mapped !== error) mapped.sapOrigin = isSapOrigin(error);
    return mapped;
}

function _classifyS4Error(error) {
    if (!error) {
        return {
            status: 500,
            message: 'Unknown error occurred during S/4HANA operation',
            code: 'UNKNOWN',
            details: []
        };
    }
    if (error.$sanitize === false) return error; // already says what the user must know: see srv/common/visibleError.js

    const message = extractS4ErrorMessage(error);
    let code = _extractErrorCode(error);

    // Closed posting period: a user-facing 400 with the fix, the SAP text kept in details.
    // The posting date is never changed automatically.
    const period = message.match(POSTING_PERIOD_CLOSED_REGEX);
    if (period) {
        return {
            status: 400,
            message: `The posting period for the posting date is closed in company code ${period[2]} (SAP currently allows periods ${period[1]}). Contact finance to open the period (MMPV). The posting date was not changed and nothing was posted.`,
            code: 'POSTING_PERIOD_CLOSED',
            details: [{ code, message: period[0], severity: 'error' }]
        };
    }
    // A client error the adapter raised itself (explicit 4xx status, no S/4 response) keeps its status,
    // e.g. a fail-closed authorization or missing-parameter check; only S/4 responses are classified below.
    if (!error.response && Number.isInteger(error.status) && error.status >= 400 && error.status < 500) {
        return {
            status: error.status,
            message: error.message || message,
            code: error.code || code,
            details: Array.isArray(error.details) ? error.details : []
        };
    }

    const sMessageLower = message.toLowerCase();
    const sCodeUpper = String(code).toUpperCase();
    const httpStatus = error.response?.status;
    const errorCode = error.code ? String(error.code).toUpperCase() : '';

    // Collect structured details if present
    const odataError = error.response?.data?.error;
    const rawDetails = odataError?.innererror?.errordetails || [];
    const hasBusiException = sCodeUpper.includes('BUSI_EXCEPTION') ||
        rawDetails.some(d => d.code && d.code.toUpperCase().includes('BUSI_EXCEPTION'));
    const hasTechException = sCodeUpper.includes('TECH_EXCEPTION') ||
        rawDetails.some(d => d.code && d.code.toUpperCase().includes('TECH_EXCEPTION'));

    let status = 500;

    // 1. Network / S/4 Gateway Unavailability (502 / 503)
    if (errorCode === 'ECONNREFUSED' || errorCode === 'ENOTFOUND' || errorCode === 'ETIMEDOUT' || errorCode === 'ECONNRESET' ||
        sMessageLower.includes('destination could not be found') ||
        sMessageLower.includes('network error') ||
        sMessageLower.includes('connection refused') ||
        sMessageLower.includes('etimedout') ||
        httpStatus === 503) {
        status = 503;
    } else if (httpStatus === 502 || httpStatus === 504 || sMessageLower.includes('gateway timeout')) {
        status = 502;
    }
    // 2. Authentication (401)
    else if (httpStatus === 401 ||
        sMessageLower.includes('unauthorized') ||
        sMessageLower.includes('authentication failed') ||
        sMessageLower.includes('logon failed') ||
        sMessageLower.includes('jwt expired')) {
        status = 401;
    }
    // 3. Authorization (403)
    else if (httpStatus === 403 ||
        sCodeUpper.includes('NOT_AUTHORIZED') ||
        sMessageLower.includes('not authorized') ||
        sMessageLower.includes('no authorization') ||
        sMessageLower.includes('forbidden')) {
        status = 403;
    }
    // 4. Resource Not Found (404)
    else if (httpStatus === 404 ||
        sMessageLower.includes('resource not found') ||
        sMessageLower.includes('does not exist in system')) {
        status = 404;
    }
    // 5. Business Conflict / Lock / Optimistic Concurrency (409)
    else if (httpStatus === 409 ||
        httpStatus === 412 ||
        sCodeUpper.includes('PRECONDITION_FAILED') ||
        sCodeUpper.includes('ETAG_CHECK_FAILED') ||
        sCodeUpper.includes('CONCURRENCY') ||
        sMessageLower.includes('locked by') ||
        sMessageLower.includes('being processed by') ||
        sMessageLower.includes('foreign lock') ||
        sMessageLower.includes('enqueue') ||
        sMessageLower.includes('precondition failed') ||
        sMessageLower.includes('etag mismatch') ||
        sMessageLower.includes('changed by another user') ||
        sMessageLower.includes('modified by another user') ||
        sMessageLower.includes('stale data')) {
        status = 409;
        if (httpStatus === 412 || sCodeUpper.includes('PRECONDITION') || sCodeUpper.includes('ETAG') ||
            sMessageLower.includes('precondition failed') || sMessageLower.includes('etag') ||
            sMessageLower.includes('changed by another user') || sMessageLower.includes('modified by another user') ||
            sMessageLower.includes('stale data')) {
            if (!code || code === 'UNKNOWN') {
                code = 'STALE_DATA';
            }
        }
    }
    // 5b. Precondition Required (428)
    else if (httpStatus === 428 || sMessageLower.includes('precondition required')) {
        status = 428;
        if (!code || code === 'UNKNOWN') {
            code = 'PRECONDITION_REQUIRED';
        }
    }
    // 6. Business Validation (422)
    // Matches S/4 Gateway CX_MGW_BUSI_EXCEPTION or standard SAP message classes (ME, M3, MM, AM, 06, BAPI)
    else if (hasBusiException ||
        /^(AM|ME|M3|MM|06|BAPI|VL|V1|00|F5)\/\d+/.test(code) ||
        rawDetails.some(d => /^(AM|ME|M3|MM|06|BAPI|VL|V1|00|F5)\/\d+/.test(d.code || '')) ||
        sMessageLower.includes('enter plant') ||
        sMessageLower.includes('enter material') ||
        sMessageLower.includes('order quantity') ||
        sMessageLower.includes('address is incomplete') ||
        sMessageLower.includes('is blocked for') ||
        sMessageLower.includes('posting period') ||
        sMessageLower.includes('tax code') ||
        sMessageLower.includes('does not exist in plant')) {
        status = 422;
    }
    // 7. Method Not Allowed (405) / Not Implemented (501)
    else if (httpStatus === 405) {
        status = 405;
        if (!code || code === 'UNKNOWN') {
            code = 'METHOD_NOT_ALLOWED';
        }
    }
    else if (httpStatus === 501) {
        status = 501;
        if (!code || code === 'UNKNOWN') {
            code = 'NOT_IMPLEMENTED';
        }
    }
    // 8. Invalid Input / Bad Request (400)
    else if (httpStatus === 400) {
        status = 400;
    }
    // 8. Explicit Technical Failure (500)
    else if (hasTechException) {
        status = 500;
    }
    // Fallback: inherit upstream HTTP status if present, otherwise 500
    else if (httpStatus && httpStatus >= 400 && httpStatus < 600) {
        status = httpStatus;
    }

    let finalMessage = message;
    if (status === 409 && (httpStatus === 412 || sCodeUpper.includes('PRECONDITION') || sCodeUpper.includes('ETAG') || sMessageLower.includes('precondition failed') || sMessageLower.includes('etag'))) {
        if (!finalMessage || sMessageLower === 'precondition failed' || sMessageLower.includes('etag check failed') || sMessageLower === 'etag condition check failed') {
            finalMessage = 'The document was changed by another user. Please refresh and review latest changes before retrying.';
        }
    } else if (status === 428) {
        if (!finalMessage || sMessageLower === 'precondition required') {
            finalMessage = 'Optimistic concurrency check failed: Precondition (If-Match) is required for this operation.';
        }
    } else if (sCodeUpper === 'OBJECTS_OBJREF_NOT_ASSIGNED_NO' || sMessageLower.includes('objects_objref_not_assigned_no') || sMessageLower.includes('cx_sy_ref_is_initial')) {
        finalMessage = "SAP S/4HANA Backend Runtime Error: 'OBJECTS_OBJREF_NOT_ASSIGNED_NO' (CX_SY_REF_IS_INITIAL). The backend OData service API_WAREHOUSE_ORDER_TASK terminated abnormally during task creation. In this SAP S/4HANA instance, the service release status is DEPRECATED and transactional creation is not supported on this software stack.";
    } else if (sCodeUpper === 'CX_SADL_ENTITY_CUD_DISABLED' || sMessageLower.includes('cx_sadl_entity_cud_disabled')) {
        finalMessage = "SAP S/4HANA Backend Operation Disabled: Creating operations are disabled for this entity in the backend software stack (CX_SADL_ENTITY_CUD_DISABLED).";
    } else if (status === 403 && httpStatus === 403 && !odataError?.message) {
        // No SAP text (an empty, HTML or "Forbidden" body): say what the 403 means instead of the raw HTTP text.
        finalMessage = SAP_NOT_AUTHORIZED_MESSAGE;
    } else if (sMessageLower.includes('all sap strategies exhausted')) {
        // Multi-strategy error — preserve the detailed breakdown
        finalMessage = message;
        status = 422;
    }

    return {
        status,
        message: finalMessage,
        code,
        details: rawDetails
    };
}

module.exports = {
    SAP_NOT_AUTHORIZED_MESSAGE,
    extractS4ErrorMessage,
    mapS4Error
};
