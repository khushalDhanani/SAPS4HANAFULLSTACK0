const LOG = require('../../../common/logger')('sales-order');
const { throwIfTextMustShow } = require('../../../common/visibleError');
const { withOptionalIdempotency } = require('../../../common/transactionAttempt');
const salesInquiryAdapter = require('../../../integration/s4hana/sd/sales-inquiry/SalesInquiryAdapter');
const { validateCreateSalesOrderPayload } = require('../../sales-inquiry/validation/salesInquiry.validation');
const { normalizeSalesDocumentData } = require('../../sales-inquiry/mapping/salesInquiry.mapper');
const { mapToS4OrderPayload } = require('../../../integration/s4hana/sd/sales-inquiry/SalesInquiryMapper');
const { resolveUserIdentity } = require('../../../auth/userIdentity');
const { extractKeyLookup } = require('../../../common/filterUtils');
const { rejectWithSapError } = require('../../../common/sapRequestError');

// The payload carries some fields under several names; a field is lost only when SAP took none of them.
const FIELD_NAMES = [
    ['CustomerGroup2'], ['PortOfLoading'], ['PortOfDischarge'], ['Incoterms', 'INCO1'], ['IncotermsLocation1', 'INCO2', 'INCO2_L']
];
const notSentToSap = (notTransmitted = []) => FIELD_NAMES
    .filter((names) => names.every((name) => notTransmitted.includes(name)))
    .map(([name]) => name);

/**
 * Registers Sales Order business handlers on the CAP service.
 *
 * @param {import('@sap/cds').Service} srv
 */
function registerSalesOrderHandlers(srv) {
    // 1. READ SalesOrders
    srv.on('READ', 'SalesOrders', async (req) => {
        const sKey = extractKeyLookup(req, 'SalesOrder');
        if (sKey) {
            try {
                const doc = await salesInquiryAdapter.getSalesOrder(sKey);
                if (doc) {
                    return doc;
                }
                return req.error(404, `Sales Order ${sKey} not found`);
            } catch (err) {
                return rejectWithSapError(req, err, { fallbackStatus: 500 });
            }
        }
        try {
            return await salesInquiryAdapter.getSalesOrders(req.query);
        } catch (err) {
            return rejectWithSapError(req, err, { fallbackStatus: 500 });
        }
    });

    // 2. READ SalesOrderItems
    srv.on('READ', 'SalesOrderItems', async (req) => {
        try {
            return await salesInquiryAdapter.readSoData(req.query);
        } catch (err) {
            return rejectWithSapError(req, err, { fallbackStatus: 500 });
        }
    });

    // 3. Action createSalesOrder
    srv.on('createSalesOrder', async (req) => {
        const validation = validateCreateSalesOrderPayload(req.data);
        if (!validation.isValid) {
            req.error(400, validation.message);
            return;
        }

        const authenticatedUser = resolveUserIdentity(req);
        const normalized = normalizeSalesDocumentData(req.data, { user: authenticatedUser, isOrder: true });

        let s4Payload;
        try {
            s4Payload = mapToS4OrderPayload(normalized.header, normalized.items, { user: authenticatedUser });
        } catch (mapErr) {
            req.error(400, `Payload mapping error: ${mapErr.message}`);
            return;
        }

        try {
            return await withOptionalIdempotency(req, {
                flow: 'SD_SO_CREATE',
                userId: authenticatedUser,
                payload: req.data,
                log: LOG,
                run: async () => {
                    const result = await salesInquiryAdapter.createSalesOrder(s4Payload.header, s4Payload.items, { user: authenticatedUser });
                    const orderId = result && (result.SalesOrder || result.SalesDocument || result.SalesOrderID);
                    if (!orderId || String(orderId).trim() === '') {
                        LOG.error('S/4HANA Sales Order creation succeeded but no Sales Order document number was returned by SAP.');
                        throw Object.assign(new Error('S/4HANA Sales Order creation succeeded but no Sales Order document number was returned by SAP. It is NOT confirmed. Check it in SAP before trying again.'), { status: 502, code: 'NO_DOCUMENT_NUMBER', $sanitize: false });
                    }
                    notSentToSap(result.notTransmitted).forEach((field) => req.warn({
                        code: 'FIELD_NOT_SENT_TO_SAP',
                        message: `${field} was not sent to SAP: the create service has no field for it.`,
                        target: field
                    }));
                    return String(orderId).trim();
                }
            });
        } catch (error) {
            LOG.error('Error creating Sales Order:', error.message);
            if (error.SalesOrder || error.SalesDocument || error.documentNumber) {
                // The order exists in SAP: this code tells the UI to treat it as created and never re-submit it.
                req.error({
                    status: error.status || 502,
                    code: 'SALES_ORDER_CREATED_VERIFICATION_FAILED',
                    message: error.message,
                    $sanitize: false // CAP would otherwise replace the code and text the screen depends on in production
                });
                return;
            }
            throwIfTextMustShow(error);
            rejectWithSapError(req, error, { fallbackStatus: 500, prefix: 'Failed to create Sales Order: ' });
        }
    });

    // 4. Function getCustomerDefaults
    srv.on('getCustomerDefaults', async (req) => {
        const { Customer, SalesOrganization, DistributionChannel, Division } = req.data || {};
        try {
            return await salesInquiryAdapter.getCustomerDefaults(Customer, SalesOrganization, DistributionChannel, Division);
        } catch (error) {
            LOG.error('Error fetching customer defaults:', error.message);
            return rejectWithSapError(req, error, { fallbackStatus: 502 });
        }
    });

    // 5. Function getSalesOrderDefaults
    srv.on('getSalesOrderDefaults', async () => {
        return await salesInquiryAdapter.getSalesOrderDefaults();
    });

    // 6. Function getSalesOrderMetrics
    srv.on('getSalesOrderMetrics', async (req) => {
        try {
            return await salesInquiryAdapter.getSalesMetrics();
        } catch (error) {
            LOG.error('Error fetching sales order metrics:', error.message);
            if (req && typeof req.error === 'function') {
                return rejectWithSapError(req, error, { fallbackStatus: 502 });
            }
            throw error;
        }
    });

    // 7. Action checkATP
    srv.on('checkATP', async (req) => {
        const { SalesOrderID, ItemID } = req.data || {};
        if (!SalesOrderID || String(SalesOrderID).trim() === '') {
            req.error(400, 'Sales document number (SalesOrderID) is required to check ATP availability');
            return;
        }
        try {
            return await salesInquiryAdapter.checkATP(SalesOrderID, ItemID);
        } catch (error) {
            LOG.error('ATP check error:', error.message);
            rejectWithSapError(req, error, { fallbackStatus: 500 });
        }
    });
}

module.exports = registerSalesOrderHandlers;
