const LOG = require('../../../../common/logger')('sales-inquiry-adapter');
const { todayYMD } = require('../../../../common/dateUtils');
const { sapKey } = require('../../sapKey');
const { preserveSapError } = require('../../S4HttpErrors');

/**
 * SalesInquiryAdapter methods: creation defaults and RFC master data (payment terms, contact persons).
 * Mixed into SalesInquiryAdapter.prototype; `this` is the adapter instance.
 */
module.exports = {
  /**
   * Sales inquiry creation defaults: only today's dates. The user picks the type (SAP refuses ZIN from this app); sales
   * area and currency come from the customer, as in VA11 (owner decision 2026-12-21).
   */
  async getSalesInquiryDefaults() {
    const today = todayYMD();
    return {
      SalesInquiryType: '',
      SalesOrganization: '',
      DistributionChannel: '',
      OrganizationDivision: '',
      SalesInquiryDate: today,
      BindingPeriodValidityStartDate: today,
      BindingPeriodValidityEndDate: today,
      TransactionCurrency: '',
      derived: true
    };
  },

  /**
   * Reads a whole SAP table via RFC_READ_TABLE (no row cap); the CAP value-help handler applies the
   * OData $filter in memory. Fails with 503 when RFC is unavailable: no local list is ever substituted.
   */
  async _readTableOrFail(table, fields, where = []) {
    try {
      return await this.rfc.readTable(table, fields, where, 0);
    } catch (err) {
      LOG.warn(`RFC readTable ${table} failed:`, err.message);
      throw preserveSapError(err, `SAP table ${table} could not be read via RFC: ${err.message}`, { fallbackStatus: 503 });
    }
  },

  /**
   * Payment terms with English texts from SAP table T052U, cached for 5 minutes.
   *
   * @returns {Promise<Array<{ PaymentTerms: string, PaymentTermsName: string }>>}
   */
  async getPaymentTerms(_query) {
    const cached = this.masterDataCache.get('paymentTerms');
    if (cached) return cached;
    const rows = await this._readTableOrFail('T052U', ['ZTERM', 'TEXT1'], ["SPRAS = 'E'"]);
    const terms = rows.map((r) => ({
      PaymentTerms: r.ZTERM ? r.ZTERM.trim() : '',
      PaymentTermsName: r.TEXT1 ? r.TEXT1.trim() : ''
    })).filter((r) => r.PaymentTerms);
    this.masterDataCache.set('paymentTerms', terms);
    return terms;
  },

  /**
   * Customer Group 2 (at this company the way of transport) with English texts from SAP table TVV2T, cached for 5 minutes.
   *
   * @returns {Promise<Array<{ CustomerGroup2: string, CustomerGroup2Name: string }>>}
   */
  async getCustomerGroups2() {
    const cached = this.masterDataCache.get('customerGroups2');
    if (cached) return cached;
    const rows = await this._readTableOrFail('TVV2T', ['KVGR2', 'BEZEI'], ["SPRAS = 'E'"]);
    const groups = rows.map((r) => ({ CustomerGroup2: r.KVGR2.trim(), CustomerGroup2Name: r.BEZEI.trim() }));
    this.masterDataCache.set('customerGroups2', groups);
    return groups;
  },

  /**
   * Contact persons from SAP table KNVK, cached for 5 minutes per customer. A `Customer eq` filter is
   * pushed to SAP; any other filter (name search) is applied in memory by the value-help handler.
   * `Customer` is returned without leading zeros, as the rest of the application shows customers.
   */
  async getContactPersons(query) {
    let sCustomer = '';
    const where = query?.SELECT?.where;
    if (Array.isArray(where)) {
      for (let i = 0; i < where.length; i++) {
        const item = where[i];
        if (item && ((item.ref && item.ref[0] === 'Customer') || item === 'Customer')) {
          if (where[i + 2] && where[i + 2].val !== undefined) {
            sCustomer = String(where[i + 2].val).trim();
          }
        }
      }
    }
    // The value comes from the caller's $filter and is embedded in an RFC_READ_TABLE WHERE text: validate it.
    const sCustPadded = sCustomer ? sapKey(sCustomer, 'kunnr', 'Customer').padStart(10, '0') : '';
    const cacheKey = `contacts:${sCustPadded || '*'}`;
    const cached = this.masterDataCache.get(cacheKey);
    if (cached) return cached;

    const rows = await this._readTableOrFail(
      'KNVK',
      ['PARNR', 'KUNNR', 'NAME1', 'NAMEV', 'TELF1'],
      sCustPadded ? [`KUNNR = '${sCustPadded}'`] : []
    );
    const noZeros = (v) => String(v || '').trim().replace(/^0+/, '');
    const contacts = rows.map((r) => {
      const first = r.NAMEV ? r.NAMEV.trim() : '';
      const last = r.NAME1 ? r.NAME1.trim() : '';
      return {
        ContactPerson: noZeros(r.PARNR),
        Customer: noZeros(r.KUNNR),
        FirstName: first,
        LastName: last,
        FullName: [first, last].filter(Boolean).join(' ') || last,
        PhoneNumber: r.TELF1 ? r.TELF1.trim() : ''
      };
    }).filter((c) => c.ContactPerson);
    this.masterDataCache.set(cacheKey, contacts);
    return contacts;
  }
};
