'use strict';

/** srv/integration/s4hana/sd/sales-inquiry/PartialSalesInquiryError.js: carries the SAP document so a retry cannot duplicate it. */

const { PartialSalesInquiryError } = require('../../../srv/integration/s4hana/sd/sales-inquiry/PartialSalesInquiryError');

describe('PartialSalesInquiryError', () => {
  test('defaults: 502, UNKNOWN step, visible text, document number from the inquiry id', () => {
    const err = new PartialSalesInquiryError('Item write failed', ' 10000012 ');
    expect(err).toBeInstanceOf(Error);
    expect(err).toMatchObject({
      name: 'PartialSalesInquiryError', message: 'Item write failed', SalesInquiry: '10000012', documentNumber: '10000012',
      isPartialCreation: true, $sanitize: false, status: 502, step: 'UNKNOWN', itemNumber: '', sapMessage: 'Item write failed'
    });
    expect(err.cause).toBeUndefined();
    expect(err.response).toBeUndefined();
  });

  test('details and the original SAP error with its response are kept', () => {
    const original = Object.assign(new Error('SAP 400'), { response: { status: 400 } });
    const err = new PartialSalesInquiryError('Price failed', 10000013, { status: 409, step: 'PRICING', itemNumber: '20', sapMessage: 'Condition PR00 missing', originalError: original });
    expect(err).toMatchObject({ status: 409, step: 'PRICING', itemNumber: '20', sapMessage: 'Condition PR00 missing', SalesInquiry: '10000013' });
    expect(err.cause).toBe(original);
    expect(err.response).toEqual({ status: 400 });
  });

  test('an original error without a response and a missing inquiry id', () => {
    const err = new PartialSalesInquiryError('x', null, { originalError: new Error('net') });
    expect(err.SalesInquiry).toBe('');
    expect(err.cause.message).toBe('net');
    expect(err.response).toBeUndefined();
  });
});
