const { throwIfTextMustShow } = require('../../../common/visibleError');
const { withOptionalIdempotency } = require('../../../common/transactionAttempt');
const LOG = require('../../../common/logger')('sales-inquiry');
const salesInquiryAdapter = require('../../../integration/s4hana/sd/sales-inquiry/SalesInquiryAdapter');
const { validateCreateSalesInquiryPayload } = require('../validation/salesInquiry.validation');
const { normalizeSalesInquiryData } = require('../mapping/salesInquiry.mapper');
const { mapToS4InquiryPayload } = require('../../../integration/s4hana/sd/sales-inquiry/SalesInquiryMapper');
const { resolveUserIdentity } = require('../../../auth/userIdentity');
const { extractKeyLookup } = require('../../../common/filterUtils');
const { rejectWithSapError } = require('../../../common/sapRequestError');

/**
 * Registers Sales Inquiry business handlers on the CAP service.
 *
 * @param {import('@sap/cds').Service} srv
 */
function registerSalesInquiryHandlers(srv) {
    // 1. READ SalesInquiries
    srv.on('READ', 'SalesInquiries', async (req) => {
        const sKey = extractKeyLookup(req, 'SalesInquiry');
        if (sKey) {
            try {
                const doc = await salesInquiryAdapter.getInquiry(sKey);
                if (doc) {
                    const header = { ...(doc.header || doc) };
                    header.to_Items = doc.items || [];
                    // The reason stays in the log: it can hold SAP paths, and the screen has its own text.
                    header.itemsUnavailable = Boolean(doc.itemsUnavailable);
                    return header;
                }
                return req.error(404, `Sales Inquiry ${sKey} not found`);
            } catch (err) {
                return rejectWithSapError(req, err, { fallbackStatus: 500 });
            }
        }
        try {
            return await salesInquiryAdapter.getInquiries(req.query);
        } catch (err) {
            return rejectWithSapError(req, err, { fallbackStatus: 500 });
        }
    });

    // 2. READ SalesInquiryItems
    srv.on('READ', 'SalesInquiryItems', async (req) => {
        try {
            return await salesInquiryAdapter.readFsData(req.query);
        } catch (err) {
            return rejectWithSapError(req, err, { fallbackStatus: 500 });
        }
    });

// 3. Action createSalesInquiry
    srv.on('createSalesInquiry', async (req) => {
        const validation = validateCreateSalesInquiryPayload(req.data);
        if (!validation.isValid) {
            req.error(400, validation.message);
            return;
        }

        const authenticatedUser = resolveUserIdentity(req);
        const normalized = normalizeSalesInquiryData(req.data, { user: authenticatedUser });

        let s4Payload;
        try {
            s4Payload = mapToS4InquiryPayload(normalized.header, normalized.items, { user: authenticatedUser });
        } catch (mapErr) {
            req.error(400, `Payload mapping error: ${mapErr.message}`);
            return;
        }

        try {
            return await withOptionalIdempotency(req, {
                flow: 'SD_INQ_CREATE',
                userId: authenticatedUser,
                payload: req.data,
                log: LOG,
                run: async () => {
                    const result = await salesInquiryAdapter.createSalesInquiryViaRfc(s4Payload.header, s4Payload.items, { user: authenticatedUser });
                    const inquiryId = result && (result.SalesInquiry || result.SalesDocument || result.SalesOrderID);
                    if (!inquiryId || String(inquiryId).trim() === '') {
                        throw Object.assign(new Error('S/4HANA Sales Inquiry creation succeeded but no Sales Inquiry document number was returned by SAP. It is NOT confirmed. Check it in SAP before trying again.'), { status: 502, code: 'NO_DOCUMENT_NUMBER', $sanitize: false });
                    }
                    return String(inquiryId).trim();
                }
            });
        } catch (error) {
            LOG.error('Error creating Sales Inquiry:', error.message);
            throwIfTextMustShow(error);
            if (error.SalesInquiry || error.documentNumber || error.name === 'PartialSalesInquiryError') {
                rejectWithSapError(req, error, { fallbackStatus: 502 });
                return;
            }
            rejectWithSapError(req, error, { fallbackStatus: 500, prefix: 'Failed to create Sales Inquiry: ' });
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

    // 4b. Function getInquiryCreationCapabilities: which incompletion procedure Z1 fields SAP can accept at creation
    srv.on('getInquiryCreationCapabilities', async (req) => {
        try {
            return await salesInquiryAdapter.getInquiryCreationCapabilities();
        } catch (error) {
            LOG.error('Error fetching inquiry creation capabilities:', error.message);
            return rejectWithSapError(req, error, { fallbackStatus: 502 });
        }
    });

    // 5. Function getSalesInquiryDefaults
    srv.on('getSalesInquiryDefaults', async () => {
        return await salesInquiryAdapter.getSalesInquiryDefaults();
    });

    // 6. Functions getSalesInquiryMetrics and getSalesOrderMetrics
    const fetchInquiryMetrics = async (req) => {
        try {
            if (typeof salesInquiryAdapter.getInquiryMetrics === 'function') {
                return await salesInquiryAdapter.getInquiryMetrics();
            }
            return await salesInquiryAdapter.getSalesMetrics({ entity: 'inquiry' });
        } catch (error) {
            LOG.error('Error fetching sales inquiry metrics:', error.message);
            if (req && typeof req.error === 'function') {
                return rejectWithSapError(req, error, { fallbackStatus: 502 });
            }
            throw error;
        }
    };
    srv.on('getSalesInquiryMetrics', fetchInquiryMetrics);
    srv.on('getSalesOrderMetrics', fetchInquiryMetrics);
}

registerSalesInquiryHandlers.registerSalesInquiryHandlers = registerSalesInquiryHandlers;
registerSalesInquiryHandlers.resolveUserIdentity = resolveUserIdentity;

module.exports = registerSalesInquiryHandlers;
