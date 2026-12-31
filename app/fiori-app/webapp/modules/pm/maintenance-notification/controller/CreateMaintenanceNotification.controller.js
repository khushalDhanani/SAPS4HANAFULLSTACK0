sap.ui.define([
    "saps4hana/fiori/controller/BaseController",
    "sap/ui/model/json/JSONModel",
    "sap/m/MessageBox",
    "sap/m/MessageToast",
    "sap/m/TableSelectDialog",
    "sap/m/Column",
    "sap/m/ColumnListItem",
    "sap/m/ObjectIdentifier",
    "sap/m/Text",
    "sap/ui/core/Fragment",
    "sap/base/util/uid",
    "saps4hana/fiori/service/ODataClient",
    "saps4hana/fiori/service/AuthService",
    "saps4hana/fiori/modules/pm/PmListState"
], function (BaseController, JSONModel, MessageBox, MessageToast, TableSelectDialog, Column, ColumnListItem, ObjectIdentifier, Text, Fragment, uid, ODataClient, AuthService, PmListState) {
    "use strict";

    function _pad2(n) {
        return n < 10 ? "0" + n : String(n);
    }

    function localDateNow() {
        var d = new Date();
        return d.getFullYear() + "-" + _pad2(d.getMonth() + 1) + "-" + _pad2(d.getDate());
    }

    function localTimeNow() {
        var d = new Date();
        return _pad2(d.getHours()) + ":" + _pad2(d.getMinutes()) + ":" + _pad2(d.getSeconds());
    }

    var MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

    function _formatShortLocalDate(iDays) {
        var d = new Date();
        d.setDate(d.getDate() + (Number(iDays) || 0));
        return d.getDate() + " " + MONTHS_SHORT[d.getMonth()] + " " + d.getFullYear();
    }

    function _stripPriorityCodePrefix(sCode, sName) {
        var sRaw = String(sName || "").trim();
        if (!sRaw) { return String(sCode || "").trim(); }
        var oRe = new RegExp("^" + String(sCode || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*[-:]\\s*", "i");
        return sRaw.replace(oRe, "").trim() || sRaw;
    }

    function emptyValidation() {
        return {
            notifTypeState: "None",
            notifTypeText: "",
            descriptionState: "None",
            descriptionText: "",
            plantState: "None",
            plantText: "",
            techObjState: "None",
            techObjText: "",
            reportedByState: "None",
            reportedByText: ""
        };
    }

    /** Breakdown is the notification type in daily use; a user who may not create it gets the first allowed type. */
    function defaultType(aTypes) {
        return aTypes.find(function (t) { return t.code === "BD"; }) || aTypes[0];
    }

    function emptyForm() {
        return {
            requestKey: "pm-notif-" + uid(),
            notificationType: "",
            description: "",
            priority: "",
            plant: "",
            equipment: "",
            functionalLocation: "",
            reportedBy: "",
            orderId: "",
            malfunctionStartDate: localDateNow(),
            malfunctionStartTime: localTimeNow(),
            breakdownIndicator: false,
            longText: ""
        };
    }

    return BaseController.extend("saps4hana.fiori.modules.pm.maintenance-notification.controller.CreateMaintenanceNotification", {
        onInit: function () {
            this._suggestTimers = {};
            this._suggestSeq = {};
            this._vhSeq = 0;
            this._equipLookupSeq = 0;
            this.getView().setModel(new JSONModel({
                busy: false,
                valueHelpBusy: false,
                canCreate: this._canCreateNotification(),
                errorText: "",
                successText: "",
                createdNumber: "",
                submitBlocked: false,
                typesCheck: "",
                typesBlocked: false,
                notificationTypes: [],
                allPriorities: [],
                priorities: [],
                selectedTypeInfo: { summaryText: "" },
                selectedPriorityInfo: { summaryText: "" },
                equipmentFlInfo: "",
                plantSuggestions: [],
                equipmentSuggestions: [],
                funcLocSuggestions: [],
                reportedBySuggestions: [],
                validation: emptyValidation(),
                form: emptyForm()
            }), "pmCreateNotifView");
            this.trackInput(this.getView().getModel("pmCreateNotifView"), true);

            var oComp = this.getOwnerComponent();
            var oRouter = oComp && oComp.getRouter ? oComp.getRouter() : null;
            if (oRouter && oRouter.getRoute("createMaintenanceNotification")) {
                oRouter.getRoute("createMaintenanceNotification").attachPatternMatched(this._onRouteMatched, this);
            }
            var oAuthModel = AuthService && typeof AuthService.getModel === "function" ? AuthService.getModel() : null;
            if (oAuthModel && typeof oAuthModel.bindProperty === "function") {
                this._oAuthUserBinding = oAuthModel.bindProperty("/user");
                this._oAuthUserBinding.attachChange(this._syncCreatePermission, this);
            }
        },

        onExit: function () {
            if (this._oAuthUserBinding) {
                this._oAuthUserBinding.detachChange(this._syncCreatePermission, this);
                this._oAuthUserBinding.destroy();
                this._oAuthUserBinding = null;
            }
        },

        _canCreateNotification: function () {
            if (AuthService && typeof AuthService.canCreateMaintenanceNotification === "function") {
                return AuthService.canCreateMaintenanceNotification();
            }
            return false;
        },

        _noPermissionMessage: function () {
            return this.getText("createMaintNotifNoPermission", null, "You don't have permission to create notifications");
        },

        _syncCreatePermission: function () {
            var oModel = this.getView() && this.getView().getModel ? this.getView().getModel("pmCreateNotifView") : null;
            if (oModel) {
                oModel.setProperty("/canCreate", this._canCreateNotification());
            }
        },

        _getLoggedInUsername: function () {
            var oComp = this.getOwnerComponent();
            var oAuthModel = oComp && oComp.getModel ? oComp.getModel("auth") : null;
            if (!oAuthModel || !oAuthModel.getProperty) { return ""; }
            return String(oAuthModel.getProperty("/user/username") || oAuthModel.getProperty("/username") || "").trim().toUpperCase();
        },

        _onRouteMatched: function () {
            var oModel = this.getView().getModel("pmCreateNotifView");
            this._syncCreatePermission();
            // The form keeps its data between visits: after a create (done or unconfirmed), that notification must not be ready to send again.
            // An equipment taken over is a new notification too: with the old key the server would take it for a repeat.
            var oPrefill = this._takePrefill();
            if (oPrefill || oModel.getProperty("/submitBlocked")) { this.onResetForm(); }
            oModel.setProperty("/errorText", "");
            oModel.setProperty("/validation", emptyValidation());

            if (!oModel.getProperty("/form/malfunctionStartDate")) {
                oModel.setProperty("/form/malfunctionStartDate", localDateNow());
            }
            if (!oModel.getProperty("/form/malfunctionStartTime")) {
                oModel.setProperty("/form/malfunctionStartTime", localTimeNow());
            }

            if (oPrefill) { this._applyPrefill(oPrefill); }

            var sUser = this._getLoggedInUsername();
            if (sUser && !oModel.getProperty("/form/reportedBy")) {
                oModel.setProperty("/form/reportedBy", sUser);
            } else if (!sUser && !oModel.getProperty("/form/reportedBy")) {
                ODataClient.get("/odata/v4/auth/getUserInfo()")
                    .then(function (res) {
                        var oInfo = res && res.value ? res.value : res;
                        var sLoaded = String((oInfo && oInfo.username) || "").trim().toUpperCase();
                        if (sLoaded && !oModel.getProperty("/form/reportedBy")) {
                            oModel.setProperty("/form/reportedBy", sLoaded);
                        }
                    })
                    .catch(function () {});
            }

            this._loadValueHelps();
        },

        /** @returns {object|null} the equipment handed over by the installed equipment page; it is handed over once */
        _takePrefill: function () {
            try {
                var sPrefill = window.sessionStorage.getItem("pmPrefillNotifEquip");
                window.sessionStorage.removeItem("pmPrefillNotifEquip");
                return sPrefill ? JSON.parse(sPrefill) : null;
            } catch (_e) {
                return null; // no storage, or not readable
            }
        },

        _applyPrefill: function (oPrefill) {
            var oModel = this.getView().getModel("pmCreateNotifView");
            if (oPrefill.plant) {
                var sPlant = String(oPrefill.plant).trim().toUpperCase();
                oModel.setProperty("/form/plant", oPrefill.plant);
                this._lastPlant = sPlant;
                this._showPlantName(sPlant);
            }
            if (oPrefill.equipment) { oModel.setProperty("/form/equipment", oPrefill.equipment); }
            if (oPrefill.equipmentName) { oModel.setProperty("/selectedEquipName", oPrefill.equipment + " — " + oPrefill.equipmentName); }
            if (oPrefill.functionalLocation) { oModel.setProperty("/form/functionalLocation", oPrefill.functionalLocation); }
            if (oPrefill.functionalLocationName) {
                oModel.setProperty("/equipmentFlInfo", oPrefill.functionalLocation + " — " + oPrefill.functionalLocationName);
            } else if (oPrefill.functionalLocation) {
                oModel.setProperty("/equipmentFlInfo", this.getText("maintNotifUiInstalledAtFunctionalLocation", [oPrefill.functionalLocation], "Installed at Functional Location: {0}"));
            }
        },

        _loadValueHelps: function () {
            var oModel = this.getView().getModel("pmCreateNotifView");
            var that = this;
            oModel.setProperty("/valueHelpBusy", true);
            return ODataClient.get("/odata/v4/notification/getValueHelps()")
                .then(function (res) {
                    var data = res && res.value ? res.value : res;
                    var aTypes = (data && Array.isArray(data.notificationTypes)) ? data.notificationTypes : [];
                    var aPrios = (data && Array.isArray(data.priorities)) ? data.priorities : [];
                    oModel.setProperty("/notificationTypes", aTypes);
                    oModel.setProperty("/allPriorities", aPrios);
                    // Types limited by the user's SAP authorizations (checked at sign-in).
                    var sCheck = String((data && data.notificationTypesCheck) || "");
                    oModel.setProperty("/typesCheck", sCheck);
                    oModel.setProperty("/typesBlocked", sCheck === "CHECK_FAILED" || sCheck === "NONE_ALLOWED");

                    var sCurrentType = String(oModel.getProperty("/form/notificationType") || "").trim().toUpperCase();
                    if (!sCurrentType && aTypes.length > 0) {
                        var oDefaultType = defaultType(aTypes);
                        sCurrentType = oDefaultType.code;
                        oModel.setProperty("/form/notificationType", sCurrentType);
                    }
                    that._applyNotificationTypeChange(sCurrentType);
                })
                .catch(function (err) {
                    var sMsg = (err && err.message) || that.getText("maintNotifUiFailedToLoadPMNotificationTypesAndPriorities", null, "Failed to load PM Notification Types and Priorities from SAP.");
                    oModel.setProperty("/errorText", sMsg);
                })
                .finally(function () {
                    oModel.setProperty("/valueHelpBusy", false);
                });
        },

        _applyNotificationTypeChange: function (sTypeCode) {
            var oModel = this.getView().getModel("pmCreateNotifView");
            var sCode = String(sTypeCode || "").trim().toUpperCase();
            oModel.setProperty("/form/notificationType", sCode);

            var aTypes = oModel.getProperty("/notificationTypes") || [];
            var oType = aTypes.find(function (t) { return String(t.code || "").toUpperCase() === sCode; });

            if (!oType) {
                oModel.setProperty("/selectedTypeInfo", { summaryText: sCode ? this.getText("maintNotifUiTypeCode", [sCode], "Type {0}") : "" });
                oModel.setProperty("/priorities", oModel.getProperty("/allPriorities") || []);
                this._applyPriorityChange(oModel.getProperty("/form/priority"));
                return;
            }

            var aInfoParts = [oType.name || oType.code];
            if (oType.orderType) { aInfoParts.push(this.getText("maintNotifUiOrderType", [oType.orderType], "Order Type: {0}")); }
            oModel.setProperty("/selectedTypeInfo", Object.assign({}, oType, { summaryText: aInfoParts.join(" · ") }));

            var aAllPrios = oModel.getProperty("/allPriorities") || [];
            var aFiltered = oType.priorityType
                ? aAllPrios.filter(function (p) { return p.priorityType === oType.priorityType; })
                : [];
            oModel.setProperty("/priorities", aFiltered);

            var sCurrentPrio = String(oModel.getProperty("/form/priority") || "").trim().toUpperCase();
            var bPrioStillValid = aFiltered.some(function (p) { return String(p.code || "").toUpperCase() === sCurrentPrio; });
            if (!bPrioStillValid) {
                oModel.setProperty("/form/priority", "");
                this._applyPriorityChange("");
            } else {
                this._applyPriorityChange(sCurrentPrio);
            }
        },

        _applyPriorityChange: function (sPrioCode) {
            var oModel = this.getView().getModel("pmCreateNotifView");
            var sCode = String(sPrioCode || "").trim().toUpperCase();
            oModel.setProperty("/form/priority", sCode);

            if (!sCode) {
                oModel.setProperty("/selectedPriorityInfo", { summaryText: "" });
                return;
            }

            var aPrios = oModel.getProperty("/priorities") || [];
            var oPrio = aPrios.find(function (p) { return String(p.code || "").toUpperCase() === sCode; });
            if (!oPrio) {
                oModel.setProperty("/selectedPriorityInfo", { summaryText: this.getText("maintNotifUiPriorityCode", [sCode], "Priority {0}") });
                return;
            }

            var sLabel = _stripPriorityCodePrefix(oPrio.code, oPrio.name);
            var aParts = [sLabel];
            if (oPrio.endUnit === "D" && typeof oPrio.endOffset === "number") {
                var sReqStart = _formatShortLocalDate(oPrio.startUnit === "D" ? (oPrio.startOffset || 0) : 0);
                var sReqEnd = _formatShortLocalDate(oPrio.endOffset);
                aParts.push(this.getText("maintNotifUiRequiredFromTo", [sReqStart, sReqEnd], "Required: {0} – {1}"));
            } else if (oPrio.responseSummary) {
                aParts.push(oPrio.responseSummary);
            }
            oModel.setProperty("/selectedPriorityInfo", Object.assign({}, oPrio, { summaryText: aParts.join(" · ") }));
        },

        /** Shows the SAP name of a plant, unless the field changed meanwhile. */
        _showPlantName: function (sPlant) {
            var oModel = this.getView().getModel("pmCreateNotifView");
            ODataClient.get("/odata/v4/notification/searchPlants(query=" + PmListState.encodeODataString(sPlant) + ")")
                .then(function (res) {
                    var aRows = (res && Array.isArray(res.value)) ? res.value : (Array.isArray(res) ? res : []);
                    var oFound = aRows.find(function (r) { return String(r.code || "").toUpperCase() === sPlant; });
                    if (oFound && oFound.name && String(oModel.getProperty("/form/plant") || "").trim().toUpperCase() === sPlant) {
                        oModel.setProperty("/selectedPlantName", oFound.code + " — " + oFound.name);
                    }
                }).catch(function () {});
        },

        /** The plant of the equipment, for an empty field or one that an earlier equipment filled; a plant the user entered stays. */
        _proposePlant: function (sEquipmentPlant) {
            var oModel = this.getView().getModel("pmCreateNotifView");
            var sPlant = String(sEquipmentPlant || "").trim().toUpperCase();
            var sCurrent = String(oModel.getProperty("/form/plant") || "").trim().toUpperCase();
            if (!sPlant || (sCurrent && sCurrent !== this._sEquipmentPlant)) { return; }
            this._sEquipmentPlant = sPlant;
            if (sPlant === sCurrent) { return; }
            this._lastPlant = sPlant; // so that this plant does not clear the equipment it came from
            oModel.setProperty("/form/plant", sPlant);
            oModel.setProperty("/selectedPlantName", "");
            oModel.setProperty("/validation/plantState", "None");
            oModel.setProperty("/validation/plantText", "");
            this._showPlantName(sPlant);
        },

        /** The plant that limits the equipment search. A plant that only came from the equipment does not: the next one may be elsewhere. */
        _equipmentSearchPlant: function () {
            var sPlant = String(this.getView().getModel("pmCreateNotifView").getProperty("/form/plant") || "").trim().toUpperCase();
            return sPlant === this._sEquipmentPlant ? "" : sPlant;
        },

        _applyPlantChange: function (sPlantCode, sPlantName) {
            var oModel = this.getView().getModel("pmCreateNotifView");
            var sNewPlant = String(sPlantCode || "").trim().toUpperCase();
            var sPrevPlant = String(this._lastPlant || "").trim().toUpperCase();
            this._sEquipmentPlant = "";
            oModel.setProperty("/form/plant", sNewPlant);
            if (sPlantName !== undefined) {
                oModel.setProperty("/selectedPlantName", sPlantName ? (sNewPlant + " — " + sPlantName) : "");
            } else if (!sNewPlant) {
                oModel.setProperty("/selectedPlantName", "");
            }
            if (sNewPlant !== sPrevPlant) {
                this._lastPlant = sNewPlant;
                oModel.setProperty("/form/equipment", "");
                oModel.setProperty("/form/functionalLocation", "");
                oModel.setProperty("/selectedEquipName", "");
                oModel.setProperty("/equipmentFlInfo", "");
                oModel.setProperty("/equipmentSuggestions", []);
                oModel.setProperty("/funcLocSuggestions", []);
                oModel.setProperty("/validation/techObjState", "None");
                oModel.setProperty("/validation/techObjText", "");
            }
        },

        _applyEquipmentSelection: function (oEquipRow) {
            this._equipLookupSeq++;
            var oModel = this.getView().getModel("pmCreateNotifView");
            var sCode = String((oEquipRow && oEquipRow.code) || "").trim().toUpperCase();
            var sName = String((oEquipRow && oEquipRow.name) || "").trim();
            var sFl = String((oEquipRow && oEquipRow.functionalLocation) || "").trim().toUpperCase();
            var sFlName = String((oEquipRow && oEquipRow.functionalLocationName) || "").trim();
            oModel.setProperty("/form/equipment", sCode);
            oModel.setProperty("/selectedEquipName", sCode && sName ? (sCode + " — " + sName) : sName);
            oModel.setProperty("/form/functionalLocation", sFl);
            if (!sCode) {
                oModel.setProperty("/equipmentFlInfo", "");
            } else if (sFl) {
                oModel.setProperty("/equipmentFlInfo", sFlName ? (sFl + " — " + sFlName) : this.getText("maintNotifUiAutoFilledFromEquipment", [sCode], "Auto-filled from Equipment {0}"));
            } else {
                oModel.setProperty("/equipmentFlInfo", this.getText("maintNotifUiNoFunctionalLocationInstalledOnThisEquipmentYou", null, "No Functional Location installed on this equipment. You can select one manually."));
            }
            oModel.setProperty("/validation/techObjState", "None");
            oModel.setProperty("/validation/techObjText", "");
            this._proposePlant(oEquipRow && oEquipRow.plant);
        },

        _debouncedSuggest: function (sKey, fnPath, sTargetProp, sQuery, sPlant) {
            var oModel = this.getView().getModel("pmCreateNotifView");
            var that = this;
            if (this._suggestTimers[sKey]) {
                clearTimeout(this._suggestTimers[sKey]);
            }
            var iSeq = (this._suggestSeq[sKey] || 0) + 1;
            this._suggestSeq[sKey] = iSeq;
            var sPlantSnapshot = sPlant !== undefined ? String(sPlant || "").trim().toUpperCase() : undefined;
            var sFormPlant = oModel.getProperty("/form/plant");

            this._suggestTimers[sKey] = setTimeout(function () {
                var aArgs = ["query=" + PmListState.encodeODataString(String(sQuery || "").trim())];
                if (sPlantSnapshot !== undefined) {
                    aArgs.push("plant=" + PmListState.encodeODataString(sPlantSnapshot));
                }
                var sUrl = fnPath + "(" + aArgs.join(",") + ")";
                ODataClient.get(sUrl)
                    .then(function (res) {
                        if (iSeq !== that._suggestSeq[sKey]) { return; }
                        if (sPlantSnapshot !== undefined && oModel.getProperty("/form/plant") !== sFormPlant) { return; }
                        var aRows = (res && Array.isArray(res.value)) ? res.value : (Array.isArray(res) ? res : []);
                        oModel.setProperty(sTargetProp, aRows);
                    })
                    .catch(function (err) {
                        if (iSeq !== that._suggestSeq[sKey]) { return; }
                        oModel.setProperty(sTargetProp, []);
                        if (err && err.message) {
                            MessageToast.show(err.message);
                        }
                    });
            }, 180);
        },

        onSuggestPlant: function (oEvent) {
            this._debouncedSuggest("plant", "/odata/v4/notification/searchPlants", "/plantSuggestions", oEvent.getParameter("suggestValue"));
        },

        onSelectPlant: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) {
                this._applyPlantChange(oItem.getKey(), oItem.getAdditionalText ? oItem.getAdditionalText() : undefined);
            }
        },

        onPlantChange: function (oEvent) {
            var sVal = String(oEvent.getParameter("value") || "").trim().toUpperCase();
            var oModel = this.getView().getModel("pmCreateNotifView");
            var aSugg = oModel.getProperty("/plantSuggestions") || [];
            var oMatch = aSugg.find(function (r) { return String(r.code || "").toUpperCase() === sVal; });
            this._applyPlantChange(sVal, oMatch ? oMatch.name : undefined);
            if (sVal && !oMatch) {
                this._showPlantName(sVal);
            }
        },

        onSuggestEquipment: function (oEvent) {
            var sPlant = this._equipmentSearchPlant();
            this._debouncedSuggest("equipment", "/odata/v4/notification/searchEquipment", "/equipmentSuggestions", oEvent.getParameter("suggestValue"), sPlant);
        },

        onSelectEquipment: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) {
                var oCtx = oItem.getBindingContext("pmCreateNotifView");
                var oRow = (oCtx && oCtx.getObject()) || { code: oItem.getKey(), functionalLocation: "" };
                this._applyEquipmentSelection(oRow);
            }
        },

        onEquipmentChange: function (oEvent) {
            var sVal = String(oEvent.getParameter("value") || "").trim().toUpperCase();
            var oModel = this.getView().getModel("pmCreateNotifView");
            var that = this;
            var iSeq = ++this._equipLookupSeq;
            oModel.setProperty("/form/equipment", sVal);
            oModel.setProperty("/selectedEquipName", "");
            oModel.setProperty("/form/functionalLocation", "");
            oModel.setProperty("/equipmentFlInfo", "");
            if (!sVal) {
                return;
            }
            var sNorm = sVal.replace(/^0+/, "");
            var aSugg = oModel.getProperty("/equipmentSuggestions") || [];
            var oMatch = aSugg.find(function (r) { return String(r.code || "").replace(/^0+/, "").toUpperCase() === sNorm; });
            if (oMatch) {
                this._applyEquipmentSelection(oMatch);
                return;
            }
            var sPlantSnapshot = String(oModel.getProperty("/form/plant") || "").trim().toUpperCase();
            var sSearchPlant = this._equipmentSearchPlant();
            var sUrl = "/odata/v4/notification/searchEquipment(query=" + PmListState.encodeODataString(sVal) + ",plant=" + PmListState.encodeODataString(sSearchPlant) + ")";
            ODataClient.get(sUrl)
                .then(function (res) {
                    if (iSeq !== that._equipLookupSeq) { return; }
                    if (String(oModel.getProperty("/form/equipment") || "").trim().toUpperCase() !== sVal) { return; }
                    if (String(oModel.getProperty("/form/plant") || "").trim().toUpperCase() !== sPlantSnapshot) { return; }
                    var aRows = (res && Array.isArray(res.value)) ? res.value : (Array.isArray(res) ? res : []);
                    var oFound = aRows.find(function (r) { return String(r.code || "").replace(/^0+/, "").toUpperCase() === sNorm; });
                    if (oFound) {
                        that._applyEquipmentSelection(oFound);
                    } else {
                        oModel.setProperty("/equipmentFlInfo", that.getText("maintNotifUiNoFunctionalLocationInstalledOnThisEquipmentYou", null, "No Functional Location installed on this equipment. You can select one manually."));
                    }
                })
                .catch(function () {
                    if (iSeq !== that._equipLookupSeq) { return; }
                });
        },

        onSuggestFuncLoc: function (oEvent) {
            var sPlant = this.getView().getModel("pmCreateNotifView").getProperty("/form/plant");
            this._debouncedSuggest("funcLoc", "/odata/v4/notification/searchFunctionalLocations", "/funcLocSuggestions", oEvent.getParameter("suggestValue"), sPlant);
        },

        onSelectFuncLoc: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) {
                this.getView().getModel("pmCreateNotifView").setProperty("/form/functionalLocation", oItem.getKey());
            }
        },

        onSuggestReportedBy: function (oEvent) {
            this._debouncedSuggest("reportedBy", "/odata/v4/notification/searchUsers", "/reportedBySuggestions", oEvent.getParameter("suggestValue"));
        },

        onSelectReportedBy: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) {
                this.getView().getModel("pmCreateNotifView").setProperty("/form/reportedBy", oItem.getKey());
            }
        },

        onSelectNotifType: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) {
                this._applyNotificationTypeChange(oItem.getKey());
            }
        },

        onNotifTypeChange: function (oEvent) {
            this._applyNotificationTypeChange(oEvent.getParameter("value"));
        },

        onSelectPriority: function (oEvent) {
            var oItem = oEvent.getParameter("selectedItem");
            if (oItem) {
                this._applyPriorityChange(oItem.getKey());
            }
        },

        onPriorityChange: function (oEvent) {
            this._applyPriorityChange(oEvent.getParameter("value"));
        },

        _openValueHelp: function (mCfg) {
            var oModel = this.getView().getModel("pmCreateNotifView");
            var that = this;
            var fnLoad = function (sQuery, oDialog) {
                var iSeq = ++that._vhSeq;
                if (mCfg.localProp) {
                    var sNeedle = String(sQuery || "").trim().toLowerCase();
                    var aAll = oModel.getProperty(mCfg.localProp) || [];
                    var aFiltered = sNeedle
                        ? aAll.filter(function (r) {
                            return String(r.code || "").toLowerCase().includes(sNeedle) ||
                                String(r.name || "").toLowerCase().includes(sNeedle);
                        })
                        : aAll;
                    oModel.setProperty("/vhItems", aFiltered.map(function (r) {
                        return Object.assign({ displayKey: mCfg.pickValue(r), displayDesc: mCfg.formatDesc ? mCfg.formatDesc(r) : (r.name || "") }, r);
                    }));
                    return;
                }
                var sPlantSnapshot = mCfg.plantParam ? String(oModel.getProperty("/form/plant") || "").trim().toUpperCase() : undefined;
                var aArgs = ["query=" + PmListState.encodeODataString(String(sQuery || "").trim())];
                if (mCfg.plantParam) {
                    aArgs.push("plant=" + PmListState.encodeODataString(sPlantSnapshot));
                }
                var sUrl = mCfg.path + "(" + aArgs.join(",") + ")";
                if (oDialog) { oDialog.setBusy(true); }
                ODataClient.get(sUrl)
                    .then(function (res) {
                        if (iSeq !== that._vhSeq) { return; }
                        var aRows = (res && Array.isArray(res.value)) ? res.value : (Array.isArray(res) ? res : []);
                        oModel.setProperty("/vhItems", aRows.map(function (r) {
                            return Object.assign({ displayKey: mCfg.pickValue(r), displayDesc: mCfg.formatDesc ? mCfg.formatDesc(r) : (r.name || "") }, r);
                        }));
                    })
                    .catch(function (err) {
                        if (iSeq !== that._vhSeq) { return; }
                        oModel.setProperty("/vhItems", []);
                        var sErr = (err && err.message) || that.getText("maintNotifUiFailedToLoadDataFromSAP", null, "Failed to load data from SAP.");
                        oModel.setProperty("/errorText", sErr);
                        MessageToast.show(sErr);
                    })
                    .finally(function () {
                        if (oDialog && iSeq === that._vhSeq) { oDialog.setBusy(false); }
                    });
            };

            if (!this._oVhDialog) {
                this._oVhDialog = new TableSelectDialog({
                    contentWidth: "44rem",
                    busyIndicatorDelay: 0,
                    columns: [
                        new Column({ width: "13rem", header: new Text({ text: "{i18n>pmColCode}" }) }),
                        new Column({ header: new Text({ text: "{i18n>pmColDescription}" }) })
                    ],
                    items: {
                        path: "pmCreateNotifView>/vhItems",
                        template: new ColumnListItem({
                            type: "Active",
                            cells: [
                                new ObjectIdentifier({ title: "{pmCreateNotifView>displayKey}" }),
                                new Text({ text: "{pmCreateNotifView>displayDesc}" })
                            ]
                        })
                    }
                });
                this.getView().addDependent(this._oVhDialog);
            }

            var oDialog = this._oVhDialog;
            oDialog.setTitle(mCfg.title);
            oDialog.setNoDataText(mCfg.noDataText || this.getText("maintNotifUiNoDataFound", null, "No data found."));
            oDialog.detachSearch(this._fnVhSearch);
            oDialog.detachConfirm(this._fnVhConfirm);

            this._fnVhSearch = function (oEvent) {
                fnLoad(oEvent.getParameter("value"), oDialog);
            };
            this._fnVhConfirm = function (oEvent) {
                var oSelected = oEvent.getParameter("selectedItem");
                if (oSelected) {
                    var oCtx = oSelected.getBindingContext("pmCreateNotifView");
                    var oRow = oCtx && oCtx.getObject();
                    if (oRow) {
                        if (mCfg.onConfirmRow) {
                            mCfg.onConfirmRow(oRow);
                        } else {
                            oModel.setProperty(mCfg.targetProp, mCfg.pickValue(oRow));
                        }
                        if (mCfg.clearStateProp) {
                            oModel.setProperty(mCfg.clearStateProp, "None");
                        }
                    }
                }
            };

            oDialog.attachSearch(this._fnVhSearch);
            oDialog.attachConfirm(this._fnVhConfirm);

            oModel.setProperty("/vhItems", []);
            oDialog.open("");
            fnLoad("", oDialog);
        },

        onValueHelpPlant: function () {
            var that = this;
            this._openValueHelp({
                title: this.getText("maintNotifUiSelectPlant", null, "Select Plant"),
                noDataText: this.getText("maintNotifUiNoPlantsFound", null, "No plants found."),
                path: "/odata/v4/notification/searchPlants",
                clearStateProp: "/validation/plantState",
                pickValue: function (r) { return r.code || ""; },
                onConfirmRow: function (r) { that._applyPlantChange(r.code || "", r.name || ""); }
            });
        },

        _loadEquipmentVh: function (sQuery, oDialog) {
            var oModel = this.getView().getModel("pmCreateNotifView");
            var sPlant = this._equipmentSearchPlant();
            var sUrl = "/odata/v4/notification/searchEquipment(query=" + PmListState.encodeODataString(String(sQuery || "").trim()) + ",plant=" + PmListState.encodeODataString(sPlant) + ")";
            if (oDialog) { oDialog.setBusy(true); }
            ODataClient.get(sUrl)
                .then(function (res) {
                    var aRows = (res && Array.isArray(res.value)) ? res.value : (Array.isArray(res) ? res : []);
                    oModel.setProperty("/vhItems", aRows);
                })
                .catch(function (err) {
                    oModel.setProperty("/vhItems", []);
                    MessageToast.show((err && err.message) || this.getText("maintNotifUiFailedToLoadEquipmentFromSAP", null, "Failed to load equipment from SAP."));
                }.bind(this))
                .finally(function () {
                    if (oDialog) { oDialog.setBusy(false); }
                });
        },

        onValueHelpEquipment: function () {
            var oModel = this.getView().getModel("pmCreateNotifView");
            oModel.setProperty("/vhItems", []);
            if (!this._oEquipVhDialog) {
                Fragment.load({
                    id: this.getView().getId(),
                    name: "saps4hana.fiori.modules.pm.maintenance-notification.fragment.EquipmentValueHelpDialog",
                    controller: this
                }).then(function (oDlg) {
                    this._oEquipVhDialog = oDlg;
                    this.getView().addDependent(oDlg);
                    oDlg.open("");
                    this._loadEquipmentVh("", oDlg);
                }.bind(this));
            } else {
                this._oEquipVhDialog.open("");
                this._loadEquipmentVh("", this._oEquipVhDialog);
            }
        },

        onEquipmentVhSearch: function (oEvent) {
            this._loadEquipmentVh(oEvent.getParameter("value") || "", oEvent.getSource());
        },

        onEquipmentVhConfirm: function (oEvent) {
            var oSelected = oEvent.getParameter("selectedItem");
            var oCtx = oSelected && oSelected.getBindingContext("pmCreateNotifView");
            var oRow = oCtx && oCtx.getObject();
            if (oRow) {
                this._applyEquipmentSelection(oRow);
                this.getView().getModel("pmCreateNotifView").setProperty("/validation/techObjState", "None");
            }
        },

        onValueHelpFuncLoc: function () {
            var sPlant = this.getView().getModel("pmCreateNotifView").getProperty("/form/plant");
            this._openValueHelp({
                title: sPlant
                    ? this.getText("maintNotifUiSelectFunctionalLocationPlant", [sPlant], "Select Functional Location (Plant {0})")
                    : this.getText("maintNotifUiSelectFunctionalLocation", null, "Select Functional Location"),
                noDataText: sPlant
                    ? this.getText("maintNotifUiNoFunctionalLocationsFoundForPlant", [sPlant], "No functional locations found for Plant {0}.")
                    : this.getText("maintNotifUiNoFunctionalLocationsFound", null, "No functional locations found."),
                path: "/odata/v4/notification/searchFunctionalLocations",
                plantParam: true,
                targetProp: "/form/functionalLocation",
                clearStateProp: "/validation/techObjState",
                pickValue: function (r) { return r.label || r.code || ""; }
            });
        },

        onValueHelpReportedBy: function () {
            this._openValueHelp({
                title: this.getText("maintNotifUiSelectReportedBySAPUser", null, "Select Reported By (SAP User)"),
                noDataText: this.getText("maintNotifUiNoSAPUsersFound", null, "No SAP users found."),
                path: "/odata/v4/notification/searchUsers",
                targetProp: "/form/reportedBy",
                clearStateProp: "/validation/reportedByState",
                pickValue: function (r) { return r.code || ""; }
            });
        },

        onValueHelpNotifType: function () {
            var that = this;
            this._openValueHelp({
                title: this.getText("maintNotifUiSelectNotificationType", null, "Select Notification Type"),
                noDataText: this.getText("maintNotifUiNoPMNotificationTypesFound", null, "No PM notification types found."),
                localProp: "/notificationTypes",
                clearStateProp: "/validation/notifTypeState",
                pickValue: function (r) { return r.code || ""; },
                formatDesc: function (r) {
                    return r.orderType ? that.getText("maintNotifUiTypeWithOrder", [r.name, r.orderType], "{0} (Order: {1})") : (r.name || "");
                },
                onConfirmRow: function (r) { that._applyNotificationTypeChange(r.code || ""); }
            });
        },

        onValueHelpPriority: function () {
            var that = this;
            this._openValueHelp({
                title: this.getText("maintNotifUiSelectPriority", null, "Select Priority"),
                noDataText: this.getText("maintNotifUiNoPrioritiesConfiguredForThisNotificationType", null, "No priorities configured for this notification type."),
                localProp: "/priorities",
                pickValue: function (r) { return r.code || ""; },
                formatDesc: function (r) {
                    return r.responseSummary ? (r.name + " (" + r.responseSummary + ")") : (r.name || "");
                },
                onConfirmRow: function (r) { that._applyPriorityChange(r.code || ""); }
            });
        },

        onCancelPress: function () {
            this.confirmDiscard(this.onNavBack.bind(this));
        },

        onNavBack: function () {
            this.getOwnerComponent().getRouter().navTo("maintenanceNotifications");
        },

        onResetForm: function () {
            var oModel = this.getView().getModel("pmCreateNotifView");
            var oForm = emptyForm();
            var sUser = this._getLoggedInUsername();
            if (sUser) {
                oForm.reportedBy = sUser;
            }
            var aTypes = oModel.getProperty("/notificationTypes") || [];
            if (aTypes.length > 0) {
                var oDefaultType = defaultType(aTypes);
                oForm.notificationType = oDefaultType.code;
            }
            this._lastPlant = "";
            this._sEquipmentPlant = "";
            oModel.setProperty("/form", oForm);
            oModel.setProperty("/busy", false); // a request still running belongs to the old form
            oModel.setProperty("/submitBlocked", false);
            oModel.setProperty("/selectedPlantName", "");
            oModel.setProperty("/selectedEquipName", "");
            oModel.setProperty("/equipmentFlInfo", "");
            oModel.setProperty("/validation", emptyValidation());
            oModel.setProperty("/errorText", "");
            oModel.setProperty("/successText", "");
            oModel.setProperty("/createdNumber", "");
            this._applyNotificationTypeChange(oForm.notificationType);
            this.trackInput(oModel, true);
        },

        _validateForm: function (oForm) {
            var oVal = emptyValidation();
            var aErrors = [];

            var sType = String(oForm.notificationType || "").trim().toUpperCase();
            if (!sType) {
                oVal.notifTypeState = "Error";
                oVal.notifTypeText = this.getText("maintNotifUiNotificationTypeIsRequired", null, "Notification Type is required.");
                aErrors.push(this.getText("maintNotifUiNotificationTypeIsRequired", null, "Notification Type is required."));
            }

            var sDesc = String(oForm.description || "").trim();
            if (!sDesc) {
                oVal.descriptionState = "Error";
                oVal.descriptionText = this.getText("maintNotifUiDescriptionIsRequired", null, "Description is required.");
                aErrors.push(this.getText("maintNotifUiDescriptionIsRequired", null, "Description is required."));
            }

            var sPlant = String(oForm.plant || "").trim().toUpperCase();
            if (!sPlant) {
                oVal.plantState = "Error";
                oVal.plantText = this.getText("maintNotifUiPlantIsRequired", null, "Plant is required.");
                aErrors.push(this.getText("maintNotifUiPlantIsRequired", null, "Plant is required."));
            }

            var sEquip = String(oForm.equipment || "").trim().toUpperCase();
            var sFuncLoc = String(oForm.functionalLocation || "").trim().toUpperCase();
            if (!sEquip && !sFuncLoc) {
                oVal.techObjState = "Error";
                oVal.techObjText = this.getText("maintNotifUiEquipmentOrFunctionalLocationIsRequired", null, "Equipment or Functional Location is required.");
                aErrors.push(this.getText("maintNotifUiEitherEquipmentOrFunctionalLocationIsRequired", null, "Either Equipment or Functional Location is required."));
            }

            var sReportedBy = String(oForm.reportedBy || "").trim().toUpperCase();
            if (!sReportedBy) {
                oVal.reportedByState = "Error";
                oVal.reportedByText = this.getText("maintNotifUiReportedByIsRequired", null, "Reported By is required.");
                aErrors.push(this.getText("maintNotifUiReportedByIsRequired", null, "Reported By is required."));
            } else if (sReportedBy.length > 12) {
                oVal.reportedByState = "Error";
                oVal.reportedByText = this.getText("maintNotifUiReportedByMustNotExceed12Characters", null, "Reported By must not exceed 12 characters.");
                aErrors.push(this.getText("maintNotifUiReportedByMustNotExceed12Characters", null, "Reported By must not exceed 12 characters."));
            }

            this.getView().getModel("pmCreateNotifView").setProperty("/validation", oVal);
            return aErrors;
        },

        onSubmit: function () {
            var oModel = this.getView().getModel("pmCreateNotifView");
            if (oModel.getProperty("/busy") || oModel.getProperty("/submitBlocked")) {
                return Promise.resolve();
            }

            this._syncCreatePermission();
            if (!oModel.getProperty("/canCreate")) {
                var sPermMsg = this._noPermissionMessage();
                oModel.setProperty("/errorText", sPermMsg);
                MessageBox.error(sPermMsg);
                return Promise.resolve();
            }

            var oForm = oModel.getProperty("/form") || {};
            var aErrors = this._validateForm(oForm);
            if (aErrors.length > 0) {
                var sErrMsg = aErrors.join(" ");
                oModel.setProperty("/errorText", sErrMsg);
                MessageBox.error(sErrMsg);
                return Promise.resolve();
            }

            oModel.setProperty("/busy", true);
            oModel.setProperty("/errorText", "");
            oModel.setProperty("/successText", "");

            var oPayload = {
                requestKey: oForm.requestKey,
                notificationType: String(oForm.notificationType || "").trim().toUpperCase(),
                description: String(oForm.description || "").trim(),
                priority: String(oForm.priority || "").trim().toUpperCase(),
                plant: String(oForm.plant || "").trim().toUpperCase(),
                equipment: String(oForm.equipment || "").trim().toUpperCase(),
                functionalLocation: String(oForm.functionalLocation || "").trim().toUpperCase(),
                reportedBy: String(oForm.reportedBy || "").trim().toUpperCase(),
                orderId: String(oForm.orderId || "").trim().toUpperCase(),
                malfunctionStartDate: String(oForm.malfunctionStartDate || "").trim(),
                malfunctionStartTime: String(oForm.malfunctionStartTime || "").trim(),
                breakdownIndicator: Boolean(oForm.breakdownIndicator),
                longText: String(oForm.longText || "").trim()
            };

            var that = this;
            // A slow answer must not touch the form of the next notification.
            var fnSameForm = function () { return oModel.getProperty("/form/requestKey") === oPayload.requestKey; };
            return ODataClient.post("/odata/v4/notification/createNotification", oPayload)
                .then(function (res) {
                    var oResult = res && res.value ? res.value : res;
                    var sNum = oResult && oResult.notificationNumber ? String(oResult.notificationNumber) : "";
                    var sMsg = (oResult && oResult.message) || that.getText("maintNotifUiNotificationCreatedInSAPS4HANA", [sNum], "Notification {0} created in SAP S/4HANA.");
                    MessageToast.show(sMsg, { closeOnBrowserNavigation: false });
                    if (!fnSameForm()) { return; }
                    oModel.setProperty("/createdNumber", sNum);
                    oModel.setProperty("/successText", sMsg);
                    // The notification exists: a second create would duplicate it. Opening the page again starts a new form.
                    oModel.setProperty("/submitBlocked", true);
                    that.getOwnerComponent().getRouter().navTo("maintenanceNotifications");
                })
                .catch(function (err) {
                    var bSapForbidden = Boolean(err && err.code === "SAP_FORBIDDEN");
                    var sErr = (err && err.status === 403 && !bSapForbidden)
                        ? that._noPermissionMessage()
                        : ((err && err.message) || that.getText("maintNotifUiFailedToCreateMaintenanceNotificationInSAPS", null, "Failed to create maintenance notification in SAP S/4HANA."));
                    if (fnSameForm()) {
                        sErr = that.blockSubmitIfNotConfirmed(oModel, sErr) || sErr;
                        // This form's key belongs to a saved notification, so only a new form can send again.
                        if (err && err.code === "REQUEST_ALREADY_SAVED") { oModel.setProperty("/submitBlocked", true); }
                        oModel.setProperty("/errorText", sErr);
                    }
                    MessageBox.error(sErr);
                })
                .finally(function () {
                    if (fnSameForm()) { oModel.setProperty("/busy", false); }
                });
        }
    });
});
