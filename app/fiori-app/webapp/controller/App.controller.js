sap.ui.define([
    "saps4hana/fiori/controller/BaseController",
    "sap/ui/model/json/JSONModel",
    "sap/ui/core/Messaging",
    "sap/ui/Device",
    "saps4hana/fiori/service/ThemeService",
    "saps4hana/fiori/service/AuthService",
    "saps4hana/fiori/controller/AppShellRouteTitleManager",
    "saps4hana/fiori/controller/AppShellNavigationManager",
    "saps4hana/fiori/service/ODataClient",
    "saps4hana/fiori/service/VersionService",
    "sap/ui/core/InvisibleMessage",
    "sap/ui/core/library"
], function (
    BaseController,
    JSONModel,
    Messaging,
    Device,
    ThemeService,
    AuthService,
    AppShellRouteTitleManager,
    AppShellNavigationManager,
    ODataClient,
    VersionService,
    InvisibleMessage,
    coreLibrary
) {
    "use strict";

    var isNode = typeof module !== "undefined" && module.exports;
    function req(mod, path) {
        if (mod && Object.keys(mod).length > 0) { return mod; }
        if (isNode) {
            try { return require(path); } catch (e) { return {}; }
        }
        return mod || {};
    }

    var modTitles = req(AppShellRouteTitleManager, "./AppShellRouteTitleManager");
    var modNav = req(AppShellNavigationManager, "./AppShellNavigationManager");

    var fnTitles = typeof createAppShellRouteTitleManager === "function" ? createAppShellRouteTitleManager : (modTitles && modTitles.createAppShellRouteTitleManager);
    var fnNav = typeof createAppShellNavigationManager === "function" ? createAppShellNavigationManager : (modNav && modNav.createAppShellNavigationManager);

    var mTitles = typeof fnTitles === "function" ? fnTitles() : {};
    var mNav = typeof fnNav === "function" ? fnNav({
        Messaging: Messaging,
        Device: Device,
        ThemeService: ThemeService,
        AuthService: AuthService,
        ODataClient: ODataClient
    }) : {};

    var oMembers = {
        onInit: function () {
            this._sCurrentRoute = "";
            var sLogoPath = sap.ui.require.toUrl("saps4hana/fiori/assets/AeElementally.png");
            this._oShellModel = new JSONModel({
                currentTitle: "",
                showNavButton: false,
                sideNavKey: "overview",
                theme: ThemeService.getSavedTheme(),
                newVersion: false,
                logoUrl: sLogoPath || "assets/AeElementally.png"
            });

            this.getView().setModel(this._oShellModel, "shellModel");
            this.getOwnerComponent().setModel(this._oShellModel, "shellModel");

            var oRouter = this.getOwnerComponent().getRouter();
            if (oRouter) {
                oRouter.attachRouteMatched(this._onRouteMatched, this);
            }
            this.getOwnerComponent().attachEvent("leaveCancelled", this._restoreSideNavKey, this);

            // Immediately synchronize shell for direct load / browser refresh
            this._syncInitialShellState();

            var oAnnouncer = InvisibleMessage.getInstance();
            VersionService.watch(function (bNew) {
                if (bNew && !this._oShellModel.getProperty("/newVersion")) {
                    oAnnouncer.announce(this.getText("newVersionText"), coreLibrary.InvisibleMessageMode.Polite);
                }
                this._oShellModel.setProperty("/newVersion", bNew);
            }.bind(this));

            // Apply official SAPUI5 compact density class to the root view
            this.getView().addStyleClass(this.getOwnerComponent().getContentDensityClass());
        },

        /** Create screens with unsaved input: the browser asks first (BaseController.trackInput). */
        onReloadNewVersion: function () {
            window.location.reload();
        },

        /** The menu marks the pressed entry itself; when the user stays on the page, the page's own entry is marked again. */
        _restoreSideNavKey: function () {
            this._oShellModel.setProperty("/sideNavKey", this._getSideNavKey(this._sCurrentRoute, this._oLastArgs));
        },

        _onRouteMatched: function (oEvent) {
            var sRouteName = oEvent.getParameter("name");
            var oArgs = oEvent.getParameter("arguments");
            this._oLastArgs = oArgs;
            this._updateShell(sRouteName, oArgs);
            this._attachListErrorStates(oEvent.getParameter("view"));
        }
    };

    Object.assign(oMembers, mTitles, mNav);

    return BaseController.extend("saps4hana.fiori.controller.App", oMembers);
});
