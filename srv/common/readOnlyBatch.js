'use strict';

/**
 * One failed read must not cancel the other reads of an OData $batch. CAP stops a multipart batch at the first error
 * unless the client sends "Prefer: odata.continue-on-error", which UI5 does not send for its automatic batches: one
 * value help SAP refuses then left every later value help of the page empty.
 *
 * Only batches made of GET requests alone get the preference. A batch with a write keeps the stop at the first error,
 * so a failed posting still holds back the ones after it.
 */

const express = require('express');
const cds = require('@sap/cds');

/**
 * @param {string} body multipart/mixed batch body
 * @returns {boolean} whether every part is one GET request; false for change sets, writes and anything unclear
 */
function isReadOnlyBatch(body) {
  if (typeof body !== 'string' || /multipart\/mixed/i.test(body)) return false;
  const parts = body.match(/^content-type:\s*application\/http/gim) || [];
  const requests = body.match(/^[A-Z]+ \S.*$/gm) || [];
  return parts.length > 0 && requests.length === parts.length && requests.every((line) => line.startsWith('GET '));
}

function preferContinueOnError(req, _res, next) {
  if (!req.headers.prefer && isReadOnlyBatch(req.body)) req.headers.prefer = 'odata.continue-on-error';
  next();
}

/** Registers the check for every OData $batch. CAP's own body parser keeps a body that is already read. */
function registerReadOnlyBatch(app) {
  const parser = express.text({ ...cds.env.server.body_parser, type: 'multipart/mixed' });
  app.post(/^\/odata\/v4\/.+\/\$batch$/, parser, preferContinueOnError);
}

module.exports = { isReadOnlyBatch, preferContinueOnError, registerReadOnlyBatch };
