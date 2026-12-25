'use strict';

/**
 * Maintenance screens take every text from the i18n bundles (scan finding U9).
 * Not covered: the fixed control key, unit and item category lists of the order detail page (code + name pairs).
 */
const fs = require('fs');
const path = require('path');

const WEBAPP = path.join(__dirname, '../../../app/fiori-app/webapp');
const PM = path.join(WEBAPP, 'modules/pm');
const files = (ext) => fs.readdirSync(PM, { recursive: true }).filter((f) => f.endsWith(ext)).map((f) => [f, fs.readFileSync(path.join(PM, f), 'utf8')]);
const bundle = (name) => new Map(fs.readFileSync(path.join(WEBAPP, 'i18n', name), 'utf8').split('\n')
    .filter((l) => /^[\w.]+\s*=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]));

const bundles = ['i18n.properties', 'i18n_en.properties'].map((n) => [n, bundle(n)]);

describe('maintenance screens have no fixed English texts', () => {
    test.each(files('.js'))('%s', (_file, source) => {
        const rest = source
            .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
            .replace(/\{ code: "[^"]*", name: "[^"]*" \}/g, '')
            .replace(/getText\(\s*"[^"]+",\s*(?:null|\[[^\]]*\]),\s*"[^"]*"/g, '');
        const fixed = rest.match(/"[A-Z][A-Za-z]*[ .][^"\n]*"|\b(?:text|title|noDataText): "[A-Za-z][^"]*"/g) || [];
        expect(fixed).toEqual([]);
    });

    test.each(files('.xml'))('%s', (_file, source) => {
        const fixed = [...source.matchAll(/\s(?:text|title|label|placeholder|tooltip|headerText|noDataText)="([^"]*)"/g)]
            .map((m) => m[1])
            .filter((v) => v !== 'HH:mm:ss') // a format, not a text
            .filter((v) => /[A-Za-z]/.test(v.replace(/\$?\{[^{}]*\}/g, (b) => (b.startsWith('{=') ? b : '')).replace(/\{=[\s\S]*\}/g, (e) => (e.match(/'[^']*[A-Z][a-z][^']*'/g) || []).join(''))));
        expect(fixed).toEqual([]);
    });

    test.each(bundles)('every text key used in the maintenance code is in %s', (_name, texts) => {
        const used = [
            ...files('.js').flatMap(([, s]) => [...s.matchAll(/getText\(\s*"([^"]+)"/g)].map((m) => m[1])),
            ...[...files('.js'), ...files('.xml')].flatMap(([, s]) => [...s.matchAll(/i18n>([\w.]+)/g)].map((m) => m[1]))
        ];
        expect([...new Set(used)].filter((k) => !texts.has(k))).toEqual([]);
    });

    test('the text in the code is the text in the bundle', () => {
        const texts = bundles[0][1];
        const different = files('.js').flatMap(([, s]) => [...s.matchAll(/getText\(\s*"(maint(?:Order|Notif)Ui\w+|pmUi\w+)",\s*(?:null|\[[^\]]*\]),\s*"([^"]*)"\)/g)])
            .filter((m) => texts.get(m[1]) !== m[2]).map((m) => m[1]);
        expect(different).toEqual([]);
    });
});

test('.env.example names the switch that attaches a drawing to its order (P6)', () => {
    expect(fs.readFileSync(path.join(WEBAPP, '../../../.env.example'), 'utf8')).toMatch(/^PM_DMS_GOS_ATTACH_ENABLED=false$/m);
});
