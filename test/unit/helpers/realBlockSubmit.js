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

/** Real WriteKeys with the two BaseController functions that use it; box doubles sap.m.MessageBox. */
function realWriteKeys(box) {
  let WriteKeys;
  const file = path.resolve(__dirname, '../../../app/fiori-app/webapp/service/WriteKeys.js');
  new Function('sap', fs.readFileSync(file, 'utf8'))({ ui: { define: (_deps, factory) => { WriteKeys = factory(box); } } });
  const { closingChangeError, openUnlocked } = realPrototype();
  return { WriteKeys, closingChangeError, openUnlocked };
}

/** Real OData text helper, for module loaders that pass their doubles by hand. */
function realODataText() {
  let ODataText;
  const file = path.resolve(__dirname, '../../../app/fiori-app/webapp/service/ODataText.js');
  new Function('sap', fs.readFileSync(file, 'utf8'))({ ui: { define: (_deps, factory) => { ODataText = factory(); } } });
  return ODataText;
}

module.exports = { realODataText, realBlockSubmit, realNewIdempotencyKey, realWriteKeys };
