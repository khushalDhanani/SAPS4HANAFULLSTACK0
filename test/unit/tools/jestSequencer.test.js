'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Sequencer = require('../../../tools/ci/jest-sequencer');
const { jestTimings } = require('../../../tools/ci/ci-timings');

const ROOT = path.resolve(__dirname, '../../..');
const TIMINGS = require('../../../tools/ci/jest-timings.json');

const asTests = (files) => files.map((f) => ({ path: path.join(ROOT, f), context: { config: { rootDir: ROOT } } }));
const namesOf = (tests) => tests.map((t) => path.relative(ROOT, t.path).split(path.sep).join('/'));

describe('tools/ci/jest-sequencer.js', () => {
    let dir;
    let written;
    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seq-'));
        written = jest.spyOn(process.stderr, 'write').mockReturnValue(true);
    });
    afterEach(() => {
        written.mockRestore();
        fs.rmSync(dir, { recursive: true });
    });
    const sequencer = (content) => {
        const s = new Sequencer();
        if (content !== undefined) {
            s.timingsFile = path.join(dir, 'timings.json');
            fs.writeFileSync(s.timingsFile, content);
        }
        return s;
    };
    const split = (s, files, shardCount) => Array.from({ length: shardCount }, (_, i) => namesOf(s.shard(asTests(files), { shardIndex: i + 1, shardCount })));
    const messages = () => written.mock.calls.flat().join('');

    it.each([3, 5, 8])('splits the real test files into %i even shards, each file once', (count) => {
        const files = [...Object.keys(TIMINGS), 'test/unit/new.test.js'];
        const shards = split(sequencer(), files, count);
        expect(shards.flat().sort()).toEqual([...files].sort());
        const totals = shards.map((s) => s.reduce((sum, f) => sum + (TIMINGS[f] ?? 0), 0));
        expect(Math.max(...totals) - Math.min(...totals)).toBeLessThan(5);
        expect(messages()).toContain(`${files.length - 1} of ${files.length} test files have a timing.`);
    });

    it('gives the same shards for the same files in another order', () => {
        const files = Object.keys(TIMINGS);
        expect(split(sequencer(), [...files].reverse(), 5)).toEqual(split(sequencer(), files, 5));
    });

    it('puts the longest file first, uses the median for a new file, and ignores deleted files', () => {
        const s = sequencer('{"a": 10, "b": 4, "c": 1, "deleted": 99}');
        expect(split(s, ['c', 'new', 'b', 'a'], 2)).toEqual([['a'], ['b', 'new', 'c']]);
    });

    it.each([['damaged JSON', '{'], ['an empty object', '{}'], ['a list', '[5]'], ['null', 'null'], ['a text', '"x"'], ['wrong values', '{"a": -1, "b": "5", "c": null}']])(
        'uses the method of Jest with a warning for %s', (_name, content) => {
            const files = ['a', 'b', 'c', 'd', 'e'];
            const shards = split(sequencer(content), files, 2);
            const original = [1, 2].map((shardIndex) => namesOf(Object.getPrototypeOf(Sequencer.prototype).shard.call({
                _shardPosition: Sequencer.prototype._shardPosition
            }, asTests(files), { shardIndex, shardCount: 2 })));
            expect(shards).toEqual(original);
            expect(shards.flat().sort()).toEqual(files);
            expect(messages()).toContain('WARNING: no usable timings');
        });

    it('does the same when the file is missing', () => {
        const s = sequencer();
        s.timingsFile = path.join(dir, 'missing.json');
        expect(split(s, ['a', 'b', 'c'], 2).flat().sort()).toEqual(['a', 'b', 'c']);
        expect(messages()).toMatch(/cannot be read[\s\S]*WARNING/);
    });

    it('finds the timing of a file that ran on another machine', () => {
        const name = '/home/runner/work/app/app/test/unit/a.test.js';
        const timings = jestTimings([[{ testResults: [{ name, startTime: 1000, endTime: 3500 }] }]]);
        expect(timings).toEqual({ 'test/unit/a.test.js': 2.5 });
        split(sequencer(JSON.stringify(timings)), ['test/unit/a.test.js'], 1);
        expect(messages()).toContain('1 of 1 test files have a timing.');
    });

    it('is the sequencer of the Jest configuration', () => {
        expect(require('../../../jest.config').testSequencer).toBe('<rootDir>/tools/ci/jest-sequencer.js');
    });
});
