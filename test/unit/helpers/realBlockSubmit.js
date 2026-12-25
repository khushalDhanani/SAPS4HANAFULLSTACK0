'use strict';

const fs = require('fs');
const path = require('path');

const FILE = path.resolve(__dirname, '../../../app/fiori-app/webapp/controller/BaseController.js');

function realPrototype() {
  let proto;
  const sap = { ui: { define: (_deps, factory) => factory({ extend: (_name, p) => { proto = p; return p; } }) } };
  new Function('sap', fs.readFileSync(FILE, 'utf8'))(sap);
  return proto;
}

/** Real BaseController functions, for controller tests whose BaseController is otherwise mocked. */
const realBlockSubmit = () => realPrototype().blockSubmitIfNotConfirmed;
const realNewIdempotencyKey = () => realPrototype().newIdempotencyKey;

module.exports = { realBlockSubmit, realNewIdempotencyKey };
