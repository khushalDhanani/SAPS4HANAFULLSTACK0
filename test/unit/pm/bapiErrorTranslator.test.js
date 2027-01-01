'use strict';

const { classifyBapiReturn } = require('../../../srv/integration/s4hana/pm/maintenance-notification/mapper');
const { translateBapiErrors } = require('../../../srv/integration/s4hana/pm/bapiErrorTranslator');

const msg = (id, number, message, v1 = '', v2 = '', v3 = '', v4 = '', type = 'E') => ({
    TYPE: type, ID: id, NUMBER: number, MESSAGE: message,
    MESSAGE_V1: v1, MESSAGE_V2: v2, MESSAGE_V3: v3, MESSAGE_V4: v4
});

describe('bapiErrorTranslator (verified DS4CLNT220 T100 messages)', () => {
    test('classifyBapiReturn preserves MESSAGE_V1..V4 variables', () => {
        const ret = classifyBapiReturn([
            msg('M3', '352', 'Material 8000009748 in SLoc FB02 of plant 1520 not maintained', '000000008000009748', 'FB02', '1520')
        ]);
        expect(ret.errors[0]).toMatchObject({
            id: 'M3', number: '352', v1: '000000008000009748', v2: 'FB02', v3: '1520', v4: ''
        });
    });

    test.each([
        [msg('M3', '352', 'raw', '000000008000009748', 'FB02', '1520'), /Material 8000009748 is not maintained for storage location FB02 in plant 1520/],
        [msg('M3', '206', 'raw', '000000008000009748', 'FB02', '1520'), /Material 8000009748 is not maintained for storage location FB02 in plant 1520/],
        [msg('M7', '238', 'raw', 'FB02', '000000008000009748', '1520', 'NEW'), /Material 8000009748 is not maintained for storage location FB02 in plant 1520 \(valuation type NEW\)/],
        [msg('M3', '757', 'raw', '1520', 'FB02'), /Material is not maintained for storage location FB02 in plant 1520/],
        [msg('M3', '351', 'raw', '000000008000009748', '1520'), /Material 8000009748 is not maintained in plant 1520/],
        [msg('M3', '354', 'raw', '1520', '', '000000008000009748'), /Accounting\/valuation data is missing for material 8000009748 in valuation area 1520/],
        [msg('M3', '058', 'raw', '000000008000009748', '1520'), /Accounting\/valuation data is missing for material 8000009748 in valuation area 1520/],
        [msg('M7', '078', 'raw', '000000008000009748', '1520'), /Accounting\/valuation data is missing for material 8000009748 in valuation area 1520/],
        [msg('M7', '232', 'raw'), /Material valuation class is missing/],
        [msg('M7', '249', 'raw', 'FB02'), /authorization for storage location FB02/],
        [msg('M3', '305', 'raw', '000000008000009748'), /Material 8000009748 does not exist or is not activated/],
        [msg('M3', '353', 'raw', 'KG', '000000008000009748'), /Unit of measure KG is not maintained for material 8000009748/],
        [msg('BAPI', '001', 'raw', 'BUS2093'), /reservation \(BUS2093\)/],
        [msg('BAPI', '001', 'raw', 'BUS2007'), /BUS2007 object/]
    ])('translates %p into an actionable business message', (raw, expected) => {
        const ret = classifyBapiReturn([raw]);
        expect(translateBapiErrors(ret)).toMatch(expected);
    });

    test('suppresses consequential BAPI 001 when a root-cause error exists, but logs all raw messages', () => {
        const log = { error: jest.fn() };
        const ret = classifyBapiReturn([
            msg('BAPI', '001', 'No instance of object type BUS2093 has been created', 'BUS2093'),
            msg('M3', '352', 'Material 8000009748 in SLoc FB02 of plant 1520 not maintained', '000000008000009748', 'FB02', '1520')
        ]);
        const out = translateBapiErrors(ret, { log, context: 'requestGatePass (4000058569)' });
        expect(out).toMatch(/Material 8000009748 is not maintained for storage location FB02 in plant 1520/);
        expect(out).not.toMatch(/BUS2093/);
        expect(log.error).toHaveBeenCalledWith(expect.stringContaining('BAPI'));
        expect(log.error).toHaveBeenCalledWith(expect.stringContaining('352'));
    });

    test('deduplicates identical translated messages and combines distinct root causes', () => {
        const ret = classifyBapiReturn([
            msg('M3', '352', 'raw1', '8000009748', 'FB02', '1520'),
            msg('M3', '206', 'raw2', '8000009748', 'FB02', '1520'),
            msg('M3', '354', 'raw3', '1520', '', '8000009748')
        ]);
        const parts = translateBapiErrors(ret).split('; ');
        expect(parts).toHaveLength(2);
        expect(parts[0]).toMatch(/storage location FB02 in plant 1520/);
        expect(parts[1]).toMatch(/Accounting\/valuation data is missing/);
    });

    test('preserves unknown SAP messages verbatim and falls back when errors are empty', () => {
        const unknown = classifyBapiReturn([msg('ZZ', '999', 'Custom SAP validation error')]);
        expect(translateBapiErrors(unknown)).toBe('Custom SAP validation error');

        expect(translateBapiErrors({ errors: [] }, { fallback: 'Fallback text' })).toBe('Fallback text');
        const noVars = classifyBapiReturn([msg('M3', '352', 'Original text without variables')]);
        expect(translateBapiErrors(noVars)).toBe('Original text without variables');
    });
});
