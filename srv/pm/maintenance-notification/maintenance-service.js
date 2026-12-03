'use strict';

const cds = require('@sap/cds');

/**
 * Delegates /odata/v4/maintenance/createPMNotification to MaintenanceNotificationService.
 */
module.exports = class MaintenanceService extends cds.ApplicationService {
    async init() {
        this.on('createPMNotification', async (req) => {
            const target = await cds.connect.to('saps4hana.pm.MaintenanceNotificationService');
            return target.tx(req).send('createPMNotification', req.data || {});
        });
        return super.init();
    }
};
