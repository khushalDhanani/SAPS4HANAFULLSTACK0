'use strict';

const {
  CustomerReturnAdapter
} = require('../../../srv/integration/s4hana/sd/customer-return/CustomerReturnAdapter');

function createMockCustomerReturnAdapter() {
  const mockHttpClient = {
    get: jest.fn(),
    post: jest.fn()
  };
  const mockRfc = {
    readTable: jest.fn(async (table, fields, where) => {
      if (table === 'KNVV') return [{ VKORG: '1000', VTWEG: '14', SPART: '00', LOEVM: '' }, { VKORG: '1000', VTWEG: '10', SPART: '52', LOEVM: '' }];
      if (table === 'T001W') return String(where).includes("'1110'") ? [{ WERKS: '1110' }] : [];
      return [];
    })
  };
  const adapter = new CustomerReturnAdapter({ client: mockHttpClient, rfcClient: mockRfc });
  return { adapter, mockHttpClient, mockRfc };
}

module.exports = { createMockCustomerReturnAdapter };
