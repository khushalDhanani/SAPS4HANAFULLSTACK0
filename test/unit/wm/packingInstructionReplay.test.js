'use strict';

/**
 * PackingInstructionService: a repeated create with the same request key gets the document of the first try. The attempt
 * record keeps only the number, and the screen opens the document by its id, so the service reads it from SAP again.
 */

jest.mock('../../../srv/common/transactionAttempt', () => ({ withOptionalIdempotency: jest.fn() }));

const cds = require('@sap/cds');
const { withOptionalIdempotency } = require('../../../srv/common/transactionAttempt');
const PackingInstructionAdapter = require('../../../srv/integration/s4hana/wm/PackingInstructionAdapter');
const PackingInstructionService = require('../../../srv/wm/packing-instruction/service');

describe('PackingInstructionService: repeated create', () => {
  const handlers = {};
  const data = { externalName: 'BOX-1' };
  /** Runs create with a stored attempt for document 77, as withOptionalIdempotency does on a repeat. */
  const repeat = () => {
    withOptionalIdempotency.mockImplementation((_req, options) => options.formatReplay('77'));
    return handlers.create({ data, user: { id: 'U1' } });
  };

  beforeAll(async () => {
    jest.spyOn(cds.ApplicationService.prototype, 'init').mockResolvedValue();
    const srv = Object.create(PackingInstructionService.prototype);
    srv.on = (event, handler) => { handlers[event] = handler; };
    await srv.init();
  });
  afterAll(() => jest.restoreAllMocks());

  test('reads the document with the stored number and never creates again', async () => {
    const create = jest.spyOn(PackingInstructionAdapter.prototype, 'create').mockResolvedValue({});
    const list = jest.spyOn(PackingInstructionAdapter.prototype, 'list').mockResolvedValue({
      Items: [{ PackingInstructionNumber: '76', PackingInstructionSystemUUID: 'a' }, { PackingInstructionNumber: '77', PackingInstructionSystemUUID: 'b' }]
    });
    const get = jest.spyOn(PackingInstructionAdapter.prototype, 'get').mockResolvedValue({ PackingInstructionNumber: '77', Items: [] });
    await expect(repeat()).resolves.toEqual({ PackingInstructionNumber: '77', Items: [] });
    expect(list).toHaveBeenCalledWith({ externalName: 'BOX-1' });
    expect(get).toHaveBeenCalledWith({ systemUUID: 'b' });
    expect(create).not.toHaveBeenCalled();
  });

  test('answers with the number alone when SAP does not list it or the read fails', async () => {
    const list = jest.spyOn(PackingInstructionAdapter.prototype, 'list').mockResolvedValue({ Items: [] });
    await expect(repeat()).resolves.toEqual({ PackingInstructionNumber: '77' });
    list.mockRejectedValue(new Error('SAP down'));
    await expect(repeat()).resolves.toEqual({ PackingInstructionNumber: '77' });
  });

  test('a first create goes to SAP and its number is what the attempt stores', async () => {
    jest.spyOn(PackingInstructionAdapter.prototype, 'create').mockResolvedValue({ PackingInstructionNumber: '80' });
    let stored;
    withOptionalIdempotency.mockImplementation(async (_req, options) => {
      const result = await options.run();
      stored = options.extractDocumentNumber(result);
      return result;
    });
    await expect(handlers.create({ data, user: { id: 'U1' } })).resolves.toEqual({ PackingInstructionNumber: '80' });
    expect(stored).toBe('80');
    expect(PackingInstructionAdapter.prototype.create).toHaveBeenCalledWith(data);
  });
});
