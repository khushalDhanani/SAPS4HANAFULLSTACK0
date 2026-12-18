'use strict';

const { resolveFunctionalLocationInternal } = require('../../../srv/integration/s4hana/pm/resolveFunctionalLocation');

describe('srv/integration/s4hana/pm/resolveFunctionalLocation', () => {
    test('returns raw trimmed value when empty, already internal (?...), or httpClient is missing', async () => {
        expect(await resolveFunctionalLocationInternal(null, '  ')).toBe('');
        expect(await resolveFunctionalLocationInternal(null, ' ?0100000000000001034 ')).toBe('?0100000000000001034');
        expect(await resolveFunctionalLocationInternal({}, '1110-P01-0')).toBe('1110-P01-0');
    });

    test('resolves internal TechnicalObject key via EAM_OBJPG_TECHNICALOBJECT_SRV and escapes quotes', async () => {
        const httpClient = {
            get: jest.fn().mockResolvedValue({
                data: { d: { results: [{ TechnicalObject: ' ?0100000000000001034 ' }] } }
            })
        };

        const resolved = await resolveFunctionalLocationInternal(httpClient, "1110-P'01");
        expect(resolved).toBe('?0100000000000001034');
        expect(httpClient.get).toHaveBeenCalledWith(expect.stringContaining("1110-P''01"));
    });

    test('falls back to original label when SAP returns no match or throws', async () => {
        const emptyClient = { get: jest.fn().mockResolvedValue({ data: { d: { results: [] } } }) };
        expect(await resolveFunctionalLocationInternal(emptyClient, '1110-P01-0')).toBe('1110-P01-0');

        const failingClient = { get: jest.fn().mockRejectedValue(new Error('timeout')) };
        expect(await resolveFunctionalLocationInternal(failingClient, '1110-P01-0')).toBe('1110-P01-0');
    });
});
