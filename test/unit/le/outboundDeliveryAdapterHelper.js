'use strict';

const {
  OutboundDeliveryAdapter,
  _formatODataV2Date,
  _parseODataV2Date
} = require('../../../srv/integration/s4hana/le/outbound-delivery/OutboundDeliveryAdapter');

function makeMockClient() {
  return {
    get: jest.fn().mockResolvedValue({ status: 200, data: { d: { results: [] } } }),
    post: jest.fn()
  };
}

const tvstzOf1120 = {
  readTable: async (_table, _fields, where) => (where[0] === "WERKS = '1120'" ? [{ WERKS: '1120', VSTEL: 'WAVG' }] : [])
};

const tvstz = (byPlant) => ({
  readTable: async (_t, _f, where) => (byPlant[where[0].slice(9, 13)] || []).map((VSTEL) => ({ VSTEL }))
});

const scopedAdapter = (mockClient, rfc) => {
  const a = new OutboundDeliveryAdapter({ client: mockClient, rfc });
  a.businessConfigResolver = null;
  return a;
};

module.exports = {
  OutboundDeliveryAdapter,
  _formatODataV2Date,
  _parseODataV2Date,
  makeMockClient,
  tvstzOf1120,
  tvstz,
  scopedAdapter
};
