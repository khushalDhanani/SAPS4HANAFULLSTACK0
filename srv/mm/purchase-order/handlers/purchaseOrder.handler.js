const cds = require('@sap/cds');
const { throwIfTextMustShow } = require('../../../common/visibleError');
const LOG = require('../../../common/logger')('purchase-order');
const purchaseOrderAdapter = require('../../../integration/s4hana/mm/purchase-order/PurchaseOrderAdapter');
const { getSupplierCurrency } = require('../../../integration/s4hana/mm/purchase-order/supplierCurrency');
const { validateCreatePurchaseOrderPayload } = require('../validation/purchaseOrder.validation');
const { normalizePurchaseOrderData } = require('../mapping/purchaseOrder.mapper');
const { mapToS4Payload } = require('../../../integration/s4hana/mm/purchase-order/PurchaseOrderMapper');
const { mapS4Error } = require('../../../integration/s4hana/S4ErrorMapper');
const { resolveUserIdentity } = require('../../../auth/userIdentity');
const { rejectWithSapError } = require('../../../common/sapRequestError');
const attempts = require('../../../common/transactionAttempt');

const FLOW = 'MM_PO_CREATE';

/** Thrown, not passed to req.error: the text must reach the screen so the user checks SAP instead of re-sending. */
function notConfirmed(poNumber) {
    const err = new Error(`Purchase Order ${poNumber} was created in SAP, but reading it back failed, so it is NOT confirmed. Check it in SAP before trying again.`);
    err.status = 502;
    err.code = 'PURCHASE_ORDER_CREATED_VERIFICATION_FAILED';
    err.$sanitize = false;
    return err;
}

/**
 * Registers Purchase Order business handlers on the CAP service.
 *
 * @param {import('@sap/cds').Service} srv
 */
function registerPurchaseOrderHandlers(srv) {
    // 1. READ PurchaseOrders
    srv.on('READ', 'PurchaseOrders', async (req) => {
        let result;
        try {
            result = await purchaseOrderAdapter.readFsData(req.query);
        } catch (err) {
            throwIfTextMustShow(err);
            return rejectWithSapError(req, err, { fallbackStatus: 502, fallbackMessage: 'Failed to read Purchase Orders from SAP S/4HANA' });
        }
        // SAP answers 200 with an empty order for a number it does not hold; shown as is, it looked approved.
        const order = Array.isArray(result) ? result[0] : result;
        if (req.query.SELECT?.one && order?.PurchaseOrder === '') {
            return req.reject(404, 'This Purchase Order was not found in SAP.');
        }
        return result;
    });

    // 2. READ PurchaseOrderItems
    srv.on('READ', 'PurchaseOrderItems', async (req) => {
        try {
            return await purchaseOrderAdapter.readFsData(req.query);
        } catch (err) {
            throwIfTextMustShow(err);
            return rejectWithSapError(req, err, { fallbackStatus: 502, fallbackMessage: 'Failed to read Purchase Order items from SAP S/4HANA' });
        }
    });

    // 2. Action createPurchaseOrder
    srv.on('createPurchaseOrder', async (req) => {
        // Step A: Business validation
        const validation = validateCreatePurchaseOrderPayload(req.data);
        if (!validation.isValid) {
            req.error(400, validation.message);
            return;
        }

        // Derive authenticated requester identity
        let authenticatedUser;
        try {
            authenticatedUser = resolveUserIdentity(req);
        } catch (authErr) {
            req.error(401, authErr.message);
            return;
        }

        // Step B: Domain normalization
        const normalized = normalizePurchaseOrderData(req.data, { user: authenticatedUser });

        // Step C: Technical mapping to S/4 OData structure
        let s4Payload;
        try {
            s4Payload = mapToS4Payload(normalized.header, normalized.items, { user: authenticatedUser });
        } catch (mapErr) {
            req.error(400, `Payload mapping error: ${mapErr.message}`);
            return;
        }

        // Step D: claim the request key, so a repeated submit can never create a second PO (ADR-0008).
        let key = null;
        try {
            key = attempts.resolveIdempotencyKey(req, { flow: 'MM_PO_CREATE', log: LOG });
        } catch (keyErr) {
            req.error(400, keyErr.message);
            return;
        }
        if (key !== null) {
            try {
                const claimed = await attempts.claim({ key, flow: FLOW, userId: authenticatedUser, payload: req.data });
                if (claimed.replay) return claimed.documentNumber;
            } catch (claimErr) {
                if (claimErr instanceof attempts.AttemptConflict) {
                    req.error({ status: 409, code: claimErr.code, message: claimErr.message });
                    return;
                }
                LOG.error('Could not record the PO create attempt:', claimErr.message);
                req.error(503, 'The Purchase Order was not sent to SAP: the request could not be recorded. Try again.');
                return;
            }
        }
        const record = async (status, documentNumber, errorCode) => {
            if (key === undefined) return;
            // The SAP outcome is already final here; a failed write of it is logged, not shown as a create failure.
            await attempts.finish({ key, status, documentNumber, errorCode })
                .catch((dbErr) => LOG.error(`Could not record PO create outcome ${status} ${documentNumber || ''}:`, dbErr.message));
        };

        // Step E: Orchestrate draft & activation via integration adapter, then read the PO back from SAP
        let poNumber;
        try {
            const result = await purchaseOrderAdapter.createPurchaseOrder(s4Payload);
            poNumber = String((result && (result.PurchaseOrder || result.PurchaseOrderNumber)) || '').trim();
        } catch (error) {
            await record(attempts.isNotConfirmed(error) ? 'UNCERTAIN' : 'REJECTED', '', error.code || error.status);
            throwIfTextMustShow(error);
            const sapError = mapS4Error(error);
            LOG.error(`Error creating PO (${sapError.status}):`, sapError.message);
            rejectWithSapError(req, sapError, { prefix: 'Failed to create Purchase Order: ' });
            return;
        }
        if (!poNumber) {
            await record('UNCERTAIN', '', 'NO_DOCUMENT_NUMBER');
            LOG.error('S/4HANA PO activation succeeded but no PurchaseOrder document number was returned by SAP.');
            req.error(502, 'S/4HANA Purchase Order creation succeeded but no Purchase Order document number was returned by SAP.');
            return;
        }
        let readBack;
        try {
            readBack = await purchaseOrderAdapter.readFsData(SELECT.from('C_PURCHASEORDER_FS_SRV.C_PurchaseOrderFs')
                .columns('PurchaseOrder').where({ PurchaseOrder: poNumber }).limit(1));
        } catch (readErr) {
            LOG.error(`PO ${poNumber} read-back failed:`, readErr.message);
        }
        const found = (Array.isArray(readBack) ? readBack[0] : readBack?.value?.[0])?.PurchaseOrder;
        if (String(found || '').trim() !== poNumber) {
            await record('UNCERTAIN', poNumber, 'READ_BACK_FAILED');
            throw notConfirmed(poNumber);
        }
        await record('CONFIRMED', poNumber, '');
        return poNumber;
    });

    // 3. Function getSupplierDefaults
    srv.on('getSupplierDefaults', async (req) => {
        const { Supplier, CompanyCode, PurchasingOrganization } = req.data || {};
        if (!Supplier || String(Supplier).trim() === '') {
            return {
                Supplier: '',
                Currency: '',
                PaymentTerms: '',
                IncotermsClassification: '',
                IncotermsLocation1: '',
                derived: false,
                source: '',
                lastPurchaseOrder: ''
            };
        }

        const sSupplier = String(Supplier).trim();
        const sPurchOrg = PurchasingOrganization ? String(PurchasingOrganization).trim() : '';
        const sCompCode = CompanyCode ? String(CompanyCode).trim() : '';
        let sLookupFailed = false;
        const pVendorCurrency = getSupplierCurrency(sSupplier, sPurchOrg); // never rejects

        try {
            const findPoWithDefaults = async (filterObj) => {
                const s4Query = SELECT.from('C_PURCHASEORDER_FS_SRV.C_PurchaseOrderFs')
                    .columns(
                        'PurchaseOrder',
                        'DocumentCurrency',
                        'PaymentTerms',
                        'IncotermsClassification',
                        'IncotermsTransferLocation',
                        'PurchasingOrganization',
                        'CompanyCode'
                    )
                    .where(filterObj)
                    .orderBy({ ref: ['PurchaseOrder'], sort: 'desc' })
                    .limit(1);
                const result = await purchaseOrderAdapter.readFsData(s4Query);
                const aOrders = Array.isArray(result) ? result : (result?.value || []);
                return aOrders.length > 0 ? aOrders[0] : null;
            };

            let po = null;
            // Attempt 1: Supplier + PurchOrg + CompCode (if both supplied)
            if (sPurchOrg && sCompCode) {
                po = await findPoWithDefaults({ Supplier: sSupplier, PurchasingOrganization: sPurchOrg, CompanyCode: sCompCode });
            }
            // Attempt 2: Supplier + CompCode (if CompCode supplied)
            if (!po && sCompCode) {
                po = await findPoWithDefaults({ Supplier: sSupplier, CompanyCode: sCompCode });
            }
            // Attempt 3: Supplier + PurchOrg (if PurchOrg supplied)
            if (!po && sPurchOrg) {
                po = await findPoWithDefaults({ Supplier: sSupplier, PurchasingOrganization: sPurchOrg });
            }
            // Attempt 4: Supplier alone (broadest commercial history for this vendor)
            if (!po) {
                po = await findPoWithDefaults({ Supplier: sSupplier });
            }

            let sValidPaymentTerms = '';
            if (po && po.PaymentTerms) {
                const termUpper = String(po.PaymentTerms).trim().toUpperCase();
                let validTermsSet = null;
                if (typeof purchaseOrderAdapter.getValidPaymentTerms === 'function') {
                    try {
                        validTermsSet = await purchaseOrderAdapter.getValidPaymentTerms();
                    } catch (_e) {
                        validTermsSet = null;
                    }
                }
                if (validTermsSet && validTermsSet.size > 0) {
                    if (validTermsSet.has(termUpper)) {
                        sValidPaymentTerms = termUpper;
                    } else {
                        LOG.warn(`Historical PO ${po.PurchaseOrder} has invalid/obsolete PaymentTerms '${po.PaymentTerms}' not present in S/4HANA customizing; omitted.`);
                    }
                } else if (termUpper !== 'AT01' && termUpper !== 'AT05' && termUpper !== 'AT06') {
                    // Fallback when S/4 payment terms value help is unreachable or in mock mode
                    sValidPaymentTerms = termUpper;
                }
            }

            // The currency is the vendor's; the last order only helps when the vendor master has none.
            const sVendorCurrency = await pVendorCurrency;
            if (sVendorCurrency || (po && (po.DocumentCurrency || sValidPaymentTerms || po.IncotermsClassification))) {
                return {
                    Supplier: sSupplier,
                    Currency: sVendorCurrency || po.DocumentCurrency || '',
                    PaymentTerms: sValidPaymentTerms,
                    IncotermsClassification: po?.IncotermsClassification || '',
                    IncotermsLocation1: po?.IncotermsTransferLocation || '',
                    derived: true,
                    source: !sVendorCurrency ? 'from last PO' : (po ? 'from vendor master (currency) and last PO' : 'from vendor master'),
                    lastPurchaseOrder: po?.PurchaseOrder || ''
                };
            }
        } catch (error) {
            LOG.warn('getSupplierDefaults readFsData failed:', error.message);
            // A failed lookup is not "no history": say so, so the screen can tell the user.
            sLookupFailed = true;
        }

        return {
            Supplier: sSupplier,
            Currency: '',
            PaymentTerms: '',
            IncotermsClassification: '',
            IncotermsLocation1: '',
            derived: false,
            source: sLookupFailed ? 'lookup failed' : '',
            lastPurchaseOrder: ''
        };
    });
}

registerPurchaseOrderHandlers.registerPurchaseOrderHandlers = registerPurchaseOrderHandlers;
registerPurchaseOrderHandlers.resolveUserIdentity = resolveUserIdentity;

module.exports = registerPurchaseOrderHandlers;
