'use strict';

const cds = require('@sap/cds');
const aiClient = require('../../srv/common/aiClient');

const { axios } = cds.test(__dirname + '/../../');

describe('Integration: POST /ai/chat/stream and uploadDrawing over real HTTP (large body parsers)', () => {
    afterEach(() => jest.restoreAllMocks());

    it('answers 401 to a caller without credentials and sends nothing to the AI provider', async () => {
        const stream = jest.spyOn(aiClient, 'chatStream');

        const res = await axios.post('/ai/chat/stream', { messages: [{ role: 'user', content: 'hi' }] }, { validateStatus: () => true });

        expect(res.status).toBe(401);
        expect(stream).not.toHaveBeenCalled();
    });

    // A malformed JSON body answers 400 if the JSON parser runs and 401 if the sign-in check runs first.
    const raw = (path, body, extra = {}) => axios.post(path, body, {
        headers: { 'Content-Type': 'application/json' },
        transformRequest: [(d) => d],
        validateStatus: () => true,
        ...extra
    });

    it.each(['/ai/chat/stream', '/odata/v4/maintenance-order/uploadDrawing'])(
        '%s refuses an anonymous caller before parsing the body', async (path) => {
            const res = await raw(path, '{"not json');
            expect(res.status).toBe(401);
        });

    it('a signed-in caller still gets the 15 MB parser on uploadDrawing (a 200 KB body is not refused as too large)', async () => {
        const body = JSON.stringify({ input: { maintenanceOrder: '', contentBase64: 'A'.repeat(200 * 1024) } });
        const res = await raw('/odata/v4/maintenance-order/uploadDrawing', body, { auth: { username: 'khushal', password: '' } });
        expect(res.status).not.toBe(401);
        expect(res.status).not.toBe(413);
    });
});
