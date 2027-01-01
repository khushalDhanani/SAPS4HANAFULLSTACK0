'use strict';

const { assertOrderInScope } = require('./orderPlantScope');
const { EXTERNAL_KEYS } = require('../../integration/s4hana/pm/maintenance-order/requisitionApproval');

// The texts reach the user, and no error names a document as a property: that would mark the request as maybe saved.
const refuse = (status, message) => Object.assign(new Error(message), { status, statusCode: status, $sanitize: false });
const plain = (value) => String(value || '').trim().replace(/^0+/, '');
const upper = (value) => String(value || '').trim().toUpperCase();

/** The creator is an SAP user, so the user of the SAP session counts beside the user of the app. */
function isOwn(adapter, user, creators) {
    const me = [user?.id, adapter.currentSapUser()].map(upper).filter(Boolean);
    return creators.some((creator) => me.includes(upper(creator)));
}

const markOwn = (adapter, user, { creators, approvalStatus: _pending, ...row }) => ({ ...row, ownRequisition: isOwn(adapter, user, creators) });

const NOT_PENDING = {
    APPROVED: (no) => `Requisition ${no} is already approved in SAP.`,
    REJECTED: (no) => `Requisition ${no} was rejected in SAP.`,
    DELETED: (no) => `Requisition ${no} is deleted in SAP.`,
    NONE: (no) => `SAP has no approval set up for requisition ${no}.`
};

/** Checks everything against what SAP has now, then releases the requisition. SAP checks the release right of the user itself. */
async function approvePending(adapter, user, input) {
    const orderNo = plain(input.maintenanceOrder);
    const number = plain(input.purchaseRequisition);
    if (!orderNo || !number) throw refuse(400, 'Maintenance order and purchase requisition are required.');
    const order = await adapter.getDetail(orderNo);
    await assertOrderInScope(user, async () => order, orderNo);
    if (!order.operations.some((op) => EXTERNAL_KEYS.includes(op.controlKey) && plain(op.purchaseRequisition) === number)) {
        throw refuse(409, `Requisition ${number} does not belong to an external operation of maintenance order ${orderNo}. Nothing was approved.`);
    }
    const requisition = await adapter.readRequisition(number);
    if (requisition.approvalStatus !== 'PENDING') {
        const reason = NOT_PENDING[requisition.approvalStatus] || ((no) => `The approval status of requisition ${no} is not clear in SAP.`);
        throw refuse(409, `${reason(number)} Nothing was approved.`);
    }
    if (!requisition.creators.length || requisition.creators.some((creator) => !creator)) {
        throw refuse(409, `SAP does not name the creator of requisition ${number}, so it cannot be approved here. Nothing was approved.`);
    }
    if (isOwn(adapter, user, requisition.creators)) {
        throw refuse(403, `You created requisition ${number}, so another person must approve it. Nothing was approved.`);
    }
    if (!requisition.totalValue) throw refuse(409, `SAP gave no readable value for requisition ${number}. Nothing was approved.`);
    if (requisition.totalValue !== String(input.totalValue || '')) {
        throw refuse(409, `Requisition ${number} has changed: its value is now ${requisition.totalValue}. Load the list again. Nothing was approved.`);
    }
    return adapter.approveRequisition(number);
}

module.exports = { approvePending, markOwn };
