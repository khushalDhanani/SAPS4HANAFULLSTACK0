'use strict';

/**
 * docs/INDEX.md lists every document under docs/ with a status and a "read when", and relative links in the
 * living documentation resolve. docs/archive/ is verbatim history, so its links are not checked. Anchors are not checked.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '../../..');
const COLLECTIONS = ['docs/archive', 'docs/evidence'];

const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

function markdownFiles(dir) {
    return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
        const file = `${dir}/${e.name}`;
        if (e.isDirectory()) return markdownFiles(file);
        return e.name.endsWith('.md') ? [file] : [];
    });
}

/** Repo-relative targets of the relative links in a markdown text; code fences, web links and anchors are skipped. */
function linkTargets(file, text) {
    return [...text.replace(/```[\s\S]*?```/g, '').matchAll(/\]\(([^)\s]+)\)/g)]
        .map((m) => m[1])
        .filter((url) => !/^(https?:|mailto:|#)/.test(url))
        .map((url) => url.replace(/#.*$/, '').replace(/:\d+(-\d+)?$/, ''))
        .map((url) => path.posix.join(path.posix.dirname(file), decodeURIComponent(url)).replace(/\/$/, ''));
}

const INDEX = 'docs/INDEX.md';
const indexText = read(INDEX);
const indexTargets = linkTargets(INDEX, indexText);

describe('documentation index', () => {
    it('lists every document outside the collections, and the collections themselves', () => {
        const documents = markdownFiles('docs')
            .filter((file) => file !== INDEX && !COLLECTIONS.some((dir) => file.startsWith(`${dir}/`)));
        expect(documents.length).toBeGreaterThan(0);
        expect([...documents, ...COLLECTIONS].filter((file) => !indexTargets.includes(file))).toEqual([]);
    });

    it('gives every listed document a status and a "read when"', () => {
        const rows = indexText.split('\n').filter((line) => line.startsWith('| ['));
        const incomplete = rows.filter((row) => {
            const cells = row.split('|').slice(1, -1).map((cell) => cell.trim());
            return cells.length !== 3 || cells.some((cell) => !cell);
        });
        expect(rows.length).toBeGreaterThan(0);
        expect(incomplete).toEqual([]);
    });

    it('is linked from AGENTS.md together with the architecture document', () => {
        expect(linkTargets('AGENTS.md', read('AGENTS.md')))
            .toEqual(expect.arrayContaining([INDEX, 'docs/architecture/ARCHITECTURE.md']));
    });
});

describe('relative links', () => {
    const files = ['AGENTS.md', 'README.md', ...['docs', 'skills', 'egm-reviews'].flatMap(markdownFiles)]
        .filter((file) => !file.startsWith('docs/archive/'));

    it('resolve in AGENTS.md, README.md, docs/, skills/ and egm-reviews/', () => {
        const broken = files.flatMap((file) => linkTargets(file, read(file))
            .filter((target) => !fs.existsSync(path.join(ROOT, target)))
            .map((target) => `${file} -> ${target}`));
        expect(broken).toEqual([]);
    });
});
