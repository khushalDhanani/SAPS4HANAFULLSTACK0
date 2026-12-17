'use strict';

const LOG = require('./logger')('csp');

/**
 * Content Security Policy of the app (roadmap M1, gap G-15). UI5 loads from the SAP CDN (app/fiori-app/webapp/index.html);
 * UI5 sets inline styles at runtime; the label and drawing previews show PDFs from blob: URLs in a frame.
 * Report-only unless CSP_ENFORCE=true: violations are reported to /csp-report and logged, nothing is blocked.
 */
const POLICY = [
  "default-src 'self'",
  "script-src 'self' https://ui5.sap.com",
  "style-src 'self' 'unsafe-inline' https://ui5.sap.com",
  "img-src 'self' data: blob: https://ui5.sap.com",
  "font-src 'self' data: https://ui5.sap.com",
  // blob: lets the page read back a PDF it generated itself (the quarantine-label E2E check does); no other origin
  "connect-src 'self' blob: https://ui5.sap.com",
  "frame-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
  'report-uri /csp-report',
].join('; ');

const enforced = (env = process.env) => String(env.CSP_ENFORCE || '').trim().toLowerCase() === 'true';
const headerName = (env = process.env) => (enforced(env) ? 'Content-Security-Policy' : 'Content-Security-Policy-Report-Only');

/** Express middleware: sets the policy header on every response. */
function applyPolicy(req, res, next) {
  res.setHeader(headerName(), POLICY);
  next();
}

/**
 * POST /csp-report: logs what the browser reports (directive, blocked source, page path), never the full report.
 * shortcut: unauthenticated and not rate-limited, only the log line is capped; add a limit if the log ever floods.
 */
function receiveReport(req, res) {
  const r = (req.body && req.body['csp-report']) || {};
  const page = String(r['document-uri'] || '').replace(/^[a-z]+:\/\/[^/]+/i, '').split(/[?#]/)[0];
  LOG.warn('CSP violation', JSON.stringify({
    directive: String(r['effective-directive'] || r['violated-directive'] || '').slice(0, 60),
    blocked: String(r['blocked-uri'] || '').slice(0, 200),
    page: page.slice(0, 200),
  }));
  res.status(204).end();
}

module.exports = { POLICY, headerName, applyPolicy, receiveReport };
