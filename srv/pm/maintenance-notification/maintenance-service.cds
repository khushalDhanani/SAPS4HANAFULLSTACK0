namespace saps4hana.pm;

using { saps4hana.pm.MaintenanceNotificationService } from './service';

/**
 * Alias CAP service exposing POST /odata/v4/maintenance/createPMNotification
 * while preserving /odata/v4/notification/createNotification for backward compatibility.
 */
@(requires: 'authenticated-user')
service MaintenanceService @(path: '/odata/v4/maintenance') {
    @(requires: ['Admin', 'PurchasingManager', 'SalesRepresentative', 'SalesManager', 'WarehouseClerk', 'WarehouseManager', 'MaintenanceUser'])
    action createPMNotification(
        requestKey                : String(100),
        requestId                 : String(100),
        notificationType          : String(4),
        description               : String(40),
        equipment                 : String(18),
        functionalLocation        : String(30),
        priority                  : String(1),
        plant                     : String(4),
        planningPlant             : String(4),
        maintenancePlant          : String(4),
        plannerGroup              : String(3),
        workCenter                : String(8),
        reportedBy                : String(12),
        orderId                   : String(12),
        externalNumber            : String(12),
        malfunctionStartDate      : String(10),
        malfunctionStartTime      : String(8),
        breakdown                 : Boolean,
        breakdownIndicator        : Boolean,
        longText                  : String,
        taskDetermination         : Boolean,
        dontCheckMandatoryPartner : Boolean,
        sender                    : String(10),
        failOnWarning             : Boolean,
        items                     : array of MaintenanceNotificationService.NotificationItemInput,
        causes                    : array of MaintenanceNotificationService.NotificationCauseInput,
        activities                : array of MaintenanceNotificationService.NotificationActivityInput,
        tasks                     : array of MaintenanceNotificationService.NotificationTaskInput,
        partners                  : array of MaintenanceNotificationService.NotificationPartnerInput
    ) returns MaintenanceNotificationService.CreateNotificationResult;
}
