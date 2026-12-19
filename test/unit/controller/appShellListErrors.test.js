'use strict';

/**
 * OData V4 list bindings do not go through ODataClient: a 401 arrives in dataReceived. The shell shows the message and
 * lets ODataClient.handleUnauthorized decide (session ended, or SAP password needed after a restart); the list is read
 * again once the password is given (SD-05, docs/deployment/saps4hana-session-loss-on-deploy-2026-12-19.md).
 */

global.sap = { ui: { define: (_deps, factory) => factory() } };
const { createAppShellNavigationManager } = require('../../../app/fiori-app/webapp/controller/AppShellNavigationManager');

function setup(handleUnauthorized) {
  let onData;
  const binding = {
    isA: (n) => n === 'sap.ui.model.odata.v4.ODataListBinding',
    getModel: () => ({}),
    isLengthFinal: () => true,
    attachDataReceived: (fn) => { onData = fn; },
    refresh: jest.fn()
  };
  const table = { isA: (n) => n === 'sap.m.Table', getBinding: () => binding, getNoDataText: () => 'No data', setNoDataText: jest.fn() };
  const Messaging = { getMessageModel: () => ({ getData: () => [], bindList: () => ({ attachChange: () => {} }) }) };
  const ODataClient = handleUnauthorized === undefined ? undefined : { handleUnauthorized };
  const nav = createAppShellNavigationManager({ Messaging, ODataClient });
  nav.getText = (_k, args) => `error: ${args[0]}`;
  nav._attachListErrorStates({ findAggregatedObjects: (_deep, pick) => [table].filter(pick) });
  const receive = (error) => onData({ getParameter: () => error });
  return { binding, table, receive };
}

const flush = () => new Promise((r) => setImmediate(r));

test('a 401 shows the message, asks ODataClient, and reads the list again once the password is given', async () => {
  const handle = jest.fn(() => Promise.resolve(true));
  const t = setup(handle);
  t.receive({ message: 'The server was updated', status: 401 });
  await flush();
  expect(t.table.setNoDataText).toHaveBeenCalledWith('error: The server was updated');
  expect(handle).toHaveBeenCalledTimes(1);
  expect(t.binding.refresh).toHaveBeenCalledTimes(1);
});

test('no refresh when no password was given; other errors and success do not ask', async () => {
  const handle = jest.fn(() => Promise.resolve(false));
  const t = setup(handle);
  t.receive({ message: 'x', status: 401 });
  await flush();
  expect(t.binding.refresh).not.toHaveBeenCalled();
  t.receive({ message: 'y', status: 500 });
  t.receive(undefined);
  await flush();
  expect(handle).toHaveBeenCalledTimes(1);
  expect(t.table.setNoDataText).toHaveBeenLastCalledWith('No data');
});

test('without ODataClient a 401 only shows the message', () => {
  const t = setup(undefined);
  expect(() => t.receive({ message: 'x', statusCode: 401 })).not.toThrow();
  expect(t.table.setNoDataText).toHaveBeenCalledWith('error: x');
});

test('in a $batch the 401 and its message come from the error cause', async () => {
  const handle = jest.fn(() => Promise.resolve(false));
  const t = setup(handle);
  t.receive({ message: 'HTTP request was not processed because $batch failed', cause: { message: 'The server was updated', status: 401 } });
  await flush();
  expect(t.table.setNoDataText).toHaveBeenCalledWith('error: The server was updated');
  expect(handle).toHaveBeenCalledTimes(1);
});

test('element bindings (Object Pages) and Input suggestion bindings are also hooked', () => {
  const attachBindingUnauthorized = jest.fn();
  const Messaging = { getMessageModel: () => ({ getData: () => [], bindList: () => ({ attachChange: () => {} }) }) };
  const nav = createAppShellNavigationManager({ Messaging, ODataClient: { attachBindingUnauthorized } });
  const elBinding = { isA: (n) => n === 'sap.ui.model.odata.v4.ODataContextBinding' };
  const suggBinding = { isA: (n) => n === 'sap.ui.model.odata.v4.ODataListBinding' };
  const input = {
    isA: (n) => n === 'sap.m.Input',
    getBinding: (agg) => (agg === 'suggestionItems' ? suggBinding : null)
  };
  nav._attachListErrorStates({
    getElementBinding: () => elBinding,
    findAggregatedObjects: (_deep, pick) => [input].filter(pick)
  });
  expect(attachBindingUnauthorized).toHaveBeenCalledWith(elBinding);
  expect(attachBindingUnauthorized).toHaveBeenCalledWith(suggBinding);
});
