/**
 * Project-wide UI consistency rules (static checks over every view / fragment).
 * One page chrome: the application ShellBar shows the title and the back button, so no page renders
 * its own. Every table has an empty-state text, no control is sized in pixels, every custom CSS class
 * used by a view exists in style.css, and UI texts come from i18n.
 */
const fs = require('fs');
const path = require('path');

const WEBAPP = path.join(__dirname, '../../../app/fiori-app/webapp');
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name);
  return e.isDirectory() ? walk(p) : [p];
});
const views = walk(WEBAPP).filter((f) => /\.(view|fragment)\.xml$/.test(f)).map((f) => ({ name: path.relative(WEBAPP, f), xml: fs.readFileSync(f, 'utf8') }));
const css = fs.readFileSync(path.join(WEBAPP, 'css/style.css'), 'utf8');
const i18n = fs.readFileSync(path.join(WEBAPP, 'i18n/i18n.properties'), 'utf8');
const i18nEn = fs.readFileSync(path.join(WEBAPP, 'i18n/i18n_en.properties'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(WEBAPP, 'manifest.json'), 'utf8'));
/** Opening tags of the given control, attributes included (bindings contain ">" so match up to the tag end). */
const tags = (xml, control) => xml.match(new RegExp(`<(?:\\w+:)?${control}\\b(?:[^>"]|"[^"]*")*>`, 'g')) || [];

test('there are views to check', () => expect(views.length).toBeGreaterThan(30));

test('no sap.m.Page renders its own title or back button (the ShellBar owns both)', () => {
  views.forEach(({ name, xml }) => tags(xml, 'Page').forEach((tag) => {
    expect(`${name}: ${/\s(title|showNavButton|navButtonPress)=/.test(tag)}`).toBe(`${name}: false`);
  }));
});

test('no DynamicPage renders its own heading title (the ShellBar owns it)', () => {
  const withOwnTitle = views.filter(({ xml }) => /<(?:\w+:)?heading>\s*<(?:\w+:)?Title\b/.test(xml)).map(({ name }) => name);
  expect(withOwnTitle).toEqual([]);
});

test('every table has an empty-state text', () => {
  views.forEach(({ name, xml }) => tags(xml, 'Table').forEach((tag) => {
    expect(`${name}: ${/\snoDataText=/.test(tag)}`).toBe(`${name}: true`);
  }));
});

test('no control is sized in pixels', () => {
  views.forEach(({ name, xml }) => expect(`${name}: ${(xml.match(/\s(?:width|height|contentWidth|contentHeight)="\d+px"/g) || []).join(',')}`).toBe(`${name}: `));
});

test('every custom CSS class used in a view is defined in style.css', () => {
  const defined = new Set([...css.matchAll(/\.([A-Za-z][\w-]*)/g)].map((m) => m[1]));
  views.forEach(({ name, xml }) => {
    const used = [...xml.matchAll(/\sclass="([^"{]*)"/g)].flatMap((m) => m[1].split(/\s+/)).filter((c) => c && !c.startsWith('sap'));
    expect(`${name}: ${[...new Set(used.filter((c) => !defined.has(c)))].join(',')}`).toBe(`${name}: `);
  });
});

test('UI texts come from i18n, and every referenced key exists in both bundles', () => {
  const keys = (src) => new Set([...src.matchAll(/^([\w.]+)=/gm)].map((m) => m[1]));
  const k = keys(i18n);
  const kEn = keys(i18nEn);
  views.forEach(({ name, xml }) => {
    const literal = [...xml.matchAll(/\s(?:text|title|header|subheader|headerText|placeholder|tooltip|noDataText)="([^"{]*[A-Za-z]{3}[^"{]*)"/g)].map((m) => m[1]);
    expect(`${name}: ${literal.join(' | ')}`).toBe(`${name}: `);
    const missing = [...new Set([...xml.matchAll(/i18n>([\w.]+)/g)].map((m) => m[1]))].filter((key) => !k.has(key) || !kEn.has(key));
    expect(`${name}: ${missing.join(',')}`).toBe(`${name}: `);
  });
  // Literal keys only: a key built at runtime (prefix + code) is followed by "+" and does not match.
  const scripts = walk(WEBAPP).filter((f) => f.endsWith('.js') && !f.includes('thirdparty'));
  const missing = scripts.flatMap((f) => [...fs.readFileSync(f, 'utf8').matchAll(/\b_?(?:getText|text)\(\s*["']([\w.]+)["']\s*[,)]/g)]
    .map((m) => m[1]).filter((key) => !k.has(key) || !kEn.has(key)).map((key) => `${path.relative(WEBAPP, f)}: ${key}`));
  expect([...new Set(missing)]).toEqual([]);
});

test('i18n bundles declare supportedLocales/fallbackLocale (browser audit: 6x 404 for i18n_en_GB.properties per page load)', () => {
  const expected = { supportedLocales: ['', 'en'], fallbackLocale: 'en' };
  expect(manifest['sap.app'].i18n).toMatchObject({ bundleUrl: 'i18n/i18n.properties', ...expected });
  expect(manifest['sap.ui5'].models.i18n.settings).toMatchObject({ bundleName: 'saps4hana.fiori.i18n.i18n', ...expected });
  for (const l of expected.supportedLocales) {
    expect(fs.existsSync(path.join(WEBAPP, 'i18n', `i18n${l ? '_' + l : ''}.properties`))).toBe(true);
  }
});

test('a create form limits every plain text field to the length SAP takes', () => {
  // Not limited: fields with suggestions (they also take a name to search for), and the inquiry item text,
  // whose length is not proven (SAP metadata says 10 for inquiries and 40 for orders).
  const open = views.filter(({ name }) => /Create[^/]*\.(view|fragment)\.xml$/.test(name)).flatMap(({ name, xml }) => tags(xml, 'Input')
    .filter((tag) => !/\s(maxLength=|type="Number"|showSuggestion="true"|editable="false")/.test(tag) && !tag.includes('SalesInquiryItemText'))
    .map((tag) => `${path.basename(name)}: ${/\svalue="([^"]*)"/.exec(tag)?.[1]}`));
  expect(open).toEqual([]);
});
