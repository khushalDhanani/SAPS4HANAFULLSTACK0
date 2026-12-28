'use strict';

/**
 * Screen readers need a name for every input field, table, list and content image (scan findings U2, U3, U6).
 * This reads the XML of all views and fragments. A placeholder or tooltip is accepted as the name only where no
 * visible label exists.
 */
const fs = require('fs');
const path = require('path');

const WEBAPP = path.join(__dirname, '../../../app/fiori-app/webapp');
const FIELDS = new Set(['Input', 'ComboBox', 'Select', 'MultiComboBox', 'MultiInput', 'DatePicker', 'TextArea', 'SearchField',
    'StepInput', 'DateRangeSelection', 'DateTimePicker', 'TimePicker', 'CheckBox', 'Switch', 'MaskInput', 'FileUploader']);
const TABLES = new Set(['Table', 'List', 'Tree', 'TreeTable']);
// UI5 names these fields itself; a second name would be read twice. In a table row it uses the column header.
const NAMED_BY_PARENT = new Set(['SimpleForm', 'FormElement', 'FilterGroupItem', 'cells']);

/** Flat list of the elements, each with its attributes, its parents and the element before it. */
function parse(xml) {
    const elements = [];
    const open = [];
    const last = [null];
    for (const [, close, tag, rest] of xml.matchAll(/<!--[\s\S]*?-->|<(\/?)([\w:.]+)((?:[^"'>]|"[^"]*"|'[^']*')*)>/g)) {
        if (!tag) continue; // a comment
        if (close) { open.pop(); last.pop(); continue; }
        const attributes = Object.fromEntries([...rest.matchAll(/([\w:.]+)\s*=\s*"([^"]*)"/g)].map(([, key, value]) => [key, value]));
        const element = { name: tag.split(':').pop(), attributes, parents: [...open], previous: last[last.length - 1] };
        elements.push(element);
        last[last.length - 1] = element;
        if (!rest.trim().endsWith('/')) { open.push(element); last.push(null); }
    }
    return elements;
}

/** A form or table row names only the fields placed directly in it, not those grouped in a box. */
function inNamelessBox(e) {
    const names = e.parents.map((p) => p.name);
    const owner = Math.max(names.lastIndexOf('SimpleForm'), names.lastIndexOf('cells'));
    return owner >= 0 && names.slice(owner).some((n) => n === 'HBox' || n === 'VBox');
}

function problems(xml) {
    const elements = parse(xml);
    const ids = new Set(elements.map((e) => e.attributes.id).filter(Boolean));
    const labelled = new Set(elements.map((e) => e.attributes.labelFor).filter(Boolean));
    const found = [];
    const report = (e, text) => found.push(`${e.name} ${e.attributes.id || e.attributes.value || e.attributes.selectedKey || ''}: ${text}`);
    for (const e of elements) {
        const a = e.attributes;
        for (const id of `${a.ariaLabelledBy || ''} ${a.labelFor || ''} ${a.initialFocus || ''}`.split(/[\s,]+/).filter(Boolean)) {
            if (!ids.has(id)) report(e, `refers to the unknown id ${id}`);
        }
        if (FIELDS.has(e.name)) {
            const byParent = e.parents.some((p) => NAMED_BY_PARENT.has(p.name)) && !inNamelessBox(e);
            const afterLabel = e.previous && e.previous.name === 'Label';
            if (byParent && a.ariaLabelledBy) report(e, 'would be read with two names');
            if (!byParent && !a.ariaLabelledBy && !labelled.has(a.id) && (afterLabel || inNamelessBox(e) || !(a.placeholder || a.tooltip || a.text))) report(e, 'has no name');
        }
        if (TABLES.has(e.name) && !a.ariaLabelledBy && !a.headerText) {
            // UI5 takes the Title of the table's own toolbar as the name.
            const hasTitle = elements.some((t) => t.name === 'Title' && t.parents.includes(e) && t.parents.some((p) => p.name === 'headerToolbar' && p.parents[p.parents.length - 1] === e));
            if (!hasTitle) report(e, 'has no name');
        }
        if (e.name === 'Image' && !a.alt && a.decorative !== 'true') report(e, 'has no alternative text');
    }
    return found;
}

const files = fs.readdirSync(WEBAPP, { recursive: true }).filter((f) => /\.(view|fragment)\.xml$/.test(f)).sort();

test('the check itself finds a missing name and a wrong reference', () => {
    expect(files.length).toBeGreaterThan(50);
    expect(problems('<V><Table id="t"><cells><Input value="{x}"/></cells></Table><Select/><Image src="{y}"/></V>')).toHaveLength(3);
    expect(problems('<V><Label text="a"/><Input id="i" placeholder="p"/></V>')).toEqual(['Input i: has no name']);
    expect(problems('<V><Label id="l"/><cells><Input ariaLabelledBy="l"/></cells></V>')).toEqual(['Input : would be read with two names']);
    expect(problems('<V><SimpleForm><Label text="a"/><Input/><HBox><Input id="i" placeholder="p"/></HBox></SimpleForm></V>')).toEqual(['Input i: has no name']);
    expect(problems('<V><cells><VBox><Input id="i" placeholder="p"/></VBox></cells></V>')).toEqual(['Input i: has no name']);
    expect(problems('<V><Input ariaLabelledBy="gone"/></V>')).toEqual(['Input : refers to the unknown id gone']);
    expect(problems('<V><!-- <Select/> it\'s "off" --><Image src="{y}"/></V>')).toEqual(['Image : has no alternative text']);
    expect(problems('<V><Label text="a" labelFor="i"/><Input id="i"/><Table><headerToolbar><Title text="a"/></headerToolbar></Table></V>')).toEqual([]);
});

test.each(files)('%s: every field, table and image has a name', (file) => {
    expect(problems(fs.readFileSync(path.join(WEBAPP, file), 'utf8'))).toEqual([]);
});

// The first field cannot be changed, or the first button cannot be undone.
test.each([
    ['modules/le/outbound-delivery/view/CreateDeliveryDialog.fragment.xml', 'comboDeliveryShippingPoint'],
    ['modules/pm/maintenance-order/fragment/UploadDrawingDialog.fragment.xml', 'pmDrawingEquipment'],
    ['modules/sd/customer-invoice/view/CancelInvoiceDialog.fragment.xml', 'btnCloseCancelInvoiceDialog'],
    ['modules/pm/maintenance-notification/fragment/NotificationDetailDialog.fragment.xml', 'pmNotifDetailCloseBtn']
])('%s starts at %s', (file, id) => {
    const dialog = parse(fs.readFileSync(path.join(WEBAPP, file), 'utf8')).find((e) => e.name === 'Dialog');
    expect(dialog.attributes.initialFocus).toBe(id);
});

/** What is wrong with the page areas of one view: exactly one main area, and every area with a name. */
function areaProblems(xml) {
    const elements = parse(xml);
    const found = [];
    const areas = elements.filter((e) => ['Page', 'ObjectPageLayout'].includes(e.name)).map((page) => {
        const info = elements.find((e) => /AccessibleLandmarkInfo$/.test(e.name) && e.parents[e.parents.length - 2] === page);
        const a = info ? info.attributes : {};
        // An object page is one main area by itself; a page only gets the areas its landmarkInfo names.
        if (page.name === 'ObjectPageLayout') return { role: 'Main', label: a.rootLabel };
        // Left out, UI5 makes these three an area without a name.
        if (['rootRole', 'headerRole', 'footerRole'].some((role) => a[role] !== 'None')) found.push(`${page.attributes.id}: unnamed area`);
        return { role: a.contentRole || 'Main', label: a.contentLabel };
    });
    if (areas.filter((a) => a.role === 'Main').length !== 1) found.push('not exactly one main area');
    if (areas.some((a) => !/^\{i18n>\w+\}$/.test(a.label || ''))) found.push('area without a name');
    return found;
}

const views = files.filter((f) => f.endsWith('.view.xml') && !f.endsWith('App.view.xml')); // App only holds the frame

test('the area check finds a missing name and a second main area', () => {
    const info = (role) => `<landmarkInfo><PageAccessibleLandmarkInfo rootRole="None" headerRole="None" footerRole="None" contentRole="${role}" contentLabel="{i18n>a}"/></landmarkInfo>`;
    expect(areaProblems('<V><Page id="p"/></V>')).toEqual(['p: unnamed area', 'area without a name']);
    expect(areaProblems(`<V><Page>${info('Main')}<Page>${info('Main')}</Page></Page></V>`)).toEqual(['not exactly one main area']);
    expect(areaProblems(`<V><Page>${info('Main')}<Page>${info('Region')}</Page></Page></V>`)).toEqual([]);
    expect(views).toHaveLength(27);
});

test.each(views)('%s: one main area, and every area has a name', (file) => {
    expect(areaProblems(fs.readFileSync(path.join(WEBAPP, file), 'utf8'))).toEqual([]);
});
