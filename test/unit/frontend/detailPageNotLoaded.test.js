'use strict';

/** A detail page whose document could not be read offers no change on it and shows no "undefined". */

const fs = require('fs');
const path = require('path');

const WEBAPP = path.join(__dirname, '../../../app/fiori-app/webapp');
const view = (file) => fs.readFileSync(path.join(WEBAPP, file), 'utf8').replace(/&amp;/g, '&');

/** Evaluates a view's expression bindings ({= ... }) with every model value missing, except i18n texts and rights. */
function emptyTexts(xml, attribute) {
  return [...xml.matchAll(new RegExp(`${attribute}="\\{=([^"]*)\\}"`, 'g'))].map(([, expression]) => {
    const js = expression.replace(/\$\{([^}]+)\}/g, (_m, p) => (p.startsWith('i18n>') ? "'text'" : p.startsWith('auth>') ? 'true' : /\/(items|components|texts)$/.test(p) ? '[]' : 'undefined'));
    return { expression, value: new Function(`return (${js});`)() };
  });
}

test.each([
  ['modules/wm/handling-unit/view/HandlingUnitDetail.view.xml'],
  ['modules/wm/packing-instruction/view/PackingInstructionDetail.view.xml']
])('%s shows no "undefined"', (file) => {
  const header = view(file).split('</ObjectHeader>')[0];
  const texts = [...emptyTexts(header, 'title'), ...emptyTexts(header, 'text')];
  expect(texts.length).toBeGreaterThan(5);
  expect(texts.filter((t) => /undefined|NaN/.test(String(t.value)))).toEqual([]);
});

test('maintenance order: every action that changes the order needs the loaded order', () => {
  const buttons = view('modules/pm/maintenance-order/view/MaintenanceOrderDetail.view.xml').match(/<Button\b(?:"[^"]*"|[^">])*>/g)
    .filter((b) => /press="\.(onReleaseOrder|onScheduleOrder|onTecoOrder|onOpenCostCenterDialog|onOpenAddOperation|onOpenAddComponent|onOpenUploadDrawing)"/.test(b));
  expect(buttons).toHaveLength(7);
  for (const button of buttons) expect(emptyTexts(button, 'enabled').map((e) => e.value)).toEqual([false]);
});

test('maintenance order: no reason beside "Add Component" before the order is loaded', () => {
  const [reason] = view('modules/pm/maintenance-order/view/MaintenanceOrderDetail.view.xml').match(/<ObjectStatus\b[^>]*id="pmAddComponentReason"(?:"[^"]*"|[^">])*>/);
  expect(emptyTexts(reason, 'visible').map((e) => e.value)).toEqual([false]);
});

test('dashboard: a tile whose figure is missing or could not be read does not show 0', () => {
  const tiles = view('view/Dashboard.view.xml').match(/<NumericContent\b(?:"[^"]*"|[^">])*>/g);
  expect(tiles.length).toBeGreaterThan(0);
  for (const tile of tiles) expect(tile).toContain('nullifyValue="false"');
});
