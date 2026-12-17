/**
 * Cross-module dashboard figures. Open to every business role at the service level; the handler then reads only
 * the metrics of the modules the caller holds a DB `read` right on (capEnforcer.readableResources), and SAP checks
 * each remaining count with the caller's own SAP identity. See srv/dashboard/service.js.
 */
@(requires: ['Viewer', 'PurchasingManager', 'SalesRepresentative', 'SalesRepresentativeNoBilling', 'SalesManager', 'WarehouseClerk', 'WarehouseManager', 'Admin', 'MaintenanceUser', 'MaintenanceViewer'])
@path: '/odata/v4/dashboard'
service DashboardService {
    /** JSON: one count (number | null) per metric plus `unavailable`, `notPermitted`, `status`, `asOf`. */
    function getDashboardMetrics() returns String;
}
