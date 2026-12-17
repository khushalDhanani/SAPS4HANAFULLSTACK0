namespace saps4hana.pm;

@(requires: 'authenticated-user')
service MaintenanceNotificationService @(path: '/odata/v4/notification') {

    type NotificationItemInput {
        itemKey             : String(4);
        itemSortNo          : String(4);
        description         : String(40);
        damageCodeGroup     : String(8);
        damageCode          : String(4);
        objectPartCodeGroup : String(8);
        objectPartCode      : String(4);
        equipment           : String(18);
        functionalLocation  : String(30);
    };

    type NotificationCauseInput {
        causeKey       : String(4);
        causeSortNo    : String(4);
        itemKey        : String(4);
        causeText      : String(40);
        causeCodeGroup : String(8);
        causeCode      : String(4);
    };

    type NotificationActivityInput {
        actKey       : String(4);
        actSortNo    : String(4);
        actText      : String(40);
        actCodeGroup : String(8);
        actCode      : String(4);
    };

    type NotificationTaskInput {
        taskKey       : String(4);
        taskSortNo    : String(4);
        taskText      : String(40);
        taskCodeGroup : String(8);
        taskCode      : String(4);
        partnerRole   : String(2);
        partner       : String(12);
    };

    type NotificationPartnerInput {
        partnerRole : String(2);
        partner     : String(12);
    };

    type SapMessage {
        type      : String(1);
        id        : String(20);
        number    : String(3);
        message   : String(220);
        field     : String(30);
        parameter : String(32);
    };

    type CreateNotificationResult {
        success            : Boolean;
        notificationNumber : String(12);
        notificationType   : String(4);
        status             : String(24);
        message            : String(255);
        requestId          : String(100);
        sapMessages        : array of SapMessage;
    };

    type NotificationDetail {
        notificationNumber : String(12);
        notificationType   : String(4);
        description        : String(40);
        equipment          : String(18);
        functionalLocation : String(30);
        priority           : String(1);
        planningPlant      : String(4);
        maintenancePlant   : String(4);
        orderId            : String(12);
        createdDate        : String(10);
    };

    type NotificationListItem {
        notificationNumber     : String(12);
        notificationType       : String(4);
        description            : String(40);
        equipment              : String(40);
        functionalLocation     : String(40);
        technicalObjectDisplay : String(85);
        technicalObjectDesc    : String(60);
        plant                  : String(4);
        plantName              : String(40);
        priority               : String(1);
        priorityText           : String(30);
        status                 : String(4);
        statusText             : String(40);
        createdDate            : String(10);
        createdTime            : String(8);
        createdBy              : String(12);
        reportedBy             : String(12);
    };

    type NotificationListResult {
        totalCount : Integer;
        items      : array of NotificationListItem;
        // Rows of this SAP page removed by the user's plant scope (capEnforcer); the next page starts after them.
        scopeFilteredCount : Integer;
    };

    type ValueHelpOption {
        code                   : String(40);
        label                  : String(40);
        name                   : String(80);
        priorityType           : String(2);
        orderType              : String(4);
        catalogProfile         : String(9);
        partnerProcedure       : String(4);
        statusProfile          : String(8);
        startOffset            : Integer;
        startUnit              : String(1);
        endOffset              : Integer;
        endUnit                : String(1);
        responseSummary        : String(60);
        plant                  : String(4);
        functionalLocation     : String(40);
        functionalLocationName : String(60);
    };

    type NotificationValueHelps {
        notificationTypes      : array of ValueHelpOption;
        priorities             : array of ValueHelpOption;
        // OK | NONE_ALLOWED | CHECK_FAILED (types limited by the SAP check at sign-in) | NOT_RESTRICTED
        notificationTypesCheck : String(20);
    };

    @(requires: ['MaintenanceUser', 'Admin'])
    action createNotification(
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
        items                     : array of NotificationItemInput,
        causes                    : array of NotificationCauseInput,
        activities                : array of NotificationActivityInput,
        tasks                     : array of NotificationTaskInput,
        partners                  : array of NotificationPartnerInput
    ) returns CreateNotificationResult;

    @(requires: ['MaintenanceUser', 'Admin'])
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
        items                     : array of NotificationItemInput,
        causes                    : array of NotificationCauseInput,
        activities                : array of NotificationActivityInput,
        tasks                     : array of NotificationTaskInput,
        partners                  : array of NotificationPartnerInput
    ) returns CreateNotificationResult;

    @(requires: ['Viewer', 'Admin', 'MaintenanceUser', 'MaintenanceViewer'])
    function getNotificationDetail(notificationNumber: String(12)) returns NotificationDetail;

    @(requires: ['Viewer', 'Admin', 'MaintenanceUser', 'MaintenanceViewer'])
    function getValueHelps() returns NotificationValueHelps;

    @(requires: ['Viewer', 'Admin', 'MaintenanceUser', 'MaintenanceViewer'])
    function searchPlants(query: String(40)) returns array of ValueHelpOption;

    @(requires: ['Viewer', 'Admin', 'MaintenanceUser', 'MaintenanceViewer'])
    function searchEquipment(query: String(40), plant: String(4)) returns array of ValueHelpOption;

    @(requires: ['Viewer', 'Admin', 'MaintenanceUser', 'MaintenanceViewer'])
    function searchFunctionalLocations(query: String(40), plant: String(4)) returns array of ValueHelpOption;

    @(requires: ['Viewer', 'Admin', 'MaintenanceUser', 'MaintenanceViewer'])
    function searchUsers(query: String(40)) returns array of ValueHelpOption;

    @(requires: ['Viewer', 'Admin', 'MaintenanceUser', 'MaintenanceViewer'])
    function list(
        searchQuery : String(100),
        status      : String(4),
        priority    : String(1),
        top         : Integer,
        skip        : Integer
    ) returns NotificationListResult;

    type NotificationLifecycleResult {
        notificationNumber : String(12);
        status             : String(4);
        statusText         : String(40);
    };

    type InstalledEquipmentItem {
        equipment              : String(40);
        description            : String(80);
        plant                  : String(4);
        functionalLocation     : String(40);
        functionalLocationName : String(80);
    };

    type InstalledEquipmentListResult {
        totalCount         : Integer;
        items              : array of InstalledEquipmentItem;
        scopeFilteredCount : Integer;
    };

    @(requires: ['Viewer', 'Admin', 'MaintenanceUser', 'MaintenanceViewer'])
    function listInstalledEquipment(
        plant       : String(4),
        searchQuery : String(100),
        top         : Integer,
        skip        : Integer
    ) returns InstalledEquipmentListResult;

    @(requires: ['MaintenanceUser', 'Admin'])
    action setInProcess(notificationNumber : String(12)) returns NotificationLifecycleResult;

    @(requires: ['MaintenanceUser', 'Admin'])
    action completeNotification(notificationNumber : String(12)) returns NotificationLifecycleResult;
}
