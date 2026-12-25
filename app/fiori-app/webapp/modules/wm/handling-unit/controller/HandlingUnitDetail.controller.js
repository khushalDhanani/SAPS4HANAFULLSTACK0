sap.ui.define([
    "saps4hana/fiori/controller/BaseController",
    "sap/ui/model/json/JSONModel",
    "saps4hana/fiori/service/ODataClient",
    "sap/ui/core/Fragment",
    "sap/m/MessageToast",
    "sap/m/MessageBox",
    "saps4hana/fiori/modules/wm/handling-unit/util/HuLabelPrinter",
    "saps4hana/fiori/modules/wm/handling-unit/util/HuLabelSizeDialog",
    "saps4hana/fiori/service/WriteKeys"
], function (BaseController, JSONModel, ODataClient, Fragment, MessageToast, MessageBox, HuLabelPrinter, HuLabelSizeDialog, WriteKeys) {
    "use strict";

    var BASE_PATH = "/odata/v4/handling-unit";

    /** Flat [{Node, ParentNode, ...}] -> nested roots with a children[] array for the TreeTable. */
    function buildTree(aNodes) {
        var mById = {};
        var aRoots = [];
        (aNodes || []).forEach(function (n) {
            mById[n.Node] = Object.assign({ children: [] }, n);
        });
        (aNodes || []).forEach(function (n) {
            var oNode = mById[n.Node];
            var oParent = n.ParentNode && mById[n.ParentNode];
            if (oParent) {
                oParent.children.push(oNode);
            } else {
                aRoots.push(oNode);
            }
        });
        return aRoots;
    }

    return BaseController.extend("saps4hana.fiori.modules.wm.handling-unit.controller.HandlingUnitDetail", {

        onInit: function () {
            this._oWriteKeys = new WriteKeys(this.newIdempotencyKey.bind(this, "wm-hu-"));
            this.setModel(new JSONModel({
                busy: false,
                message: "",
                messageType: "Information",
                header: {},
                items: [],
                tree: [],
                serials: []
            }), "huDetail");
            this.getModel("huDetail").setSizeLimit(5000);
            this.setModel(new JSONModel({ material: "", quantity: "", unit: "", batch: "", plant: "", storageLocation: "", busy: false, error: "" }), "huPack");
            this.getRouter().getRoute("wmHandlingUnitDetail").attachPatternMatched(this.onRouteMatched, this);
        },

        /** Picks a label size, then prints the loaded handling unit at that size (via a hidden iframe). Cancel = no-op. */
        onPrint: function () {
            var o = this.getModel("huDetail").getData();
            var self = this;
            HuLabelSizeDialog.open(this, { verb: "print", count: 1 }).then(function (sKey) {
                if (!sKey) { return; }
                HuLabelPrinter.printRecords([{ header: o.header, items: o.items, serials: o.serials || [] }], self._labelTexts(), sKey)
                    .catch(function (oError) { MessageBox.error((oError && oError.message) || self.getText("huLoadError")); });
            });
        },

        _labelTexts: function () {
            var m = {};
            HuLabelPrinter.TEXT_KEYS.forEach(function (k) { m[k] = this.getText(k); }, this);
            return m;
        },

        onRouteMatched: function (oEvent) {
            var oArgs = oEvent.getParameter("arguments");
            this._sHu = decodeURIComponent(oArgs.hu);
            this._oQuery = oArgs["?query"] || {};
            this._load();
        },

        /**
         * (Re)loads header, items, tree and serials for the current HU; called on route match and after every write.
         * @returns {Promise<boolean>} true when the handling unit was read and is still the one shown
         */
        _load: function () {
            var sHu = this._sHu;
            var oQuery = this._oQuery;
            var oModel = this.getModel("huDetail");
            var q = function (s) { return "'" + encodeURIComponent((s || "").trim().replace(/'/g, "''")) + "'"; };

            // Pack and unpack act on this._sHu, so an answer for another handling unit must never reach the page.
            var that = this;
            var iRequest = this._iLoad = (this._iLoad || 0) + 1;
            var fnOutdated = function () { return iRequest !== that._iLoad; };

            oModel.setData({ busy: true, message: "", messageType: "Information", header: {}, items: [], tree: [], serials: [] });

            var bLoaded = false;
            return ODataClient.get(BASE_PATH + "/detail(handlingUnitExternalID=" + q(sHu) + ",warehouse=" + q(oQuery.wh) + ")")
                .then(function (oResult) {
                    if (fnOutdated()) { return; }
                    oModel.setProperty("/header", oResult);
                    oModel.setProperty("/items", oResult.Items || []);
                    bLoaded = true;
                }).catch(function (oError) {
                    if (fnOutdated()) { return; }
                    oModel.setProperty("/messageType", "Error");
                    oModel.setProperty("/message", (oError && oError.message) || this.getText("huLoadError"));
                }.bind(this)).then(function () {
                    if (fnOutdated()) { return false; }
                    var oHeader = oModel.getProperty("/header") || {};
                    // char32 the packing tree needs: from the URL query on navigation, else resolved by detail()
                    // from the monitor so a direct link / refresh still loads the tree.
                    var sChar32 = oQuery.char32 || oHeader.HandlingUnitIDChar32;
                    var sOrigin = oQuery.origin || oHeader.HandlingUnitOrigin || "ERP";
                    var sVenum = oHeader.HandlingUnitInternalNumber;
                    var aTasks = [];
                    if (sChar32) {
                        aTasks.push(ODataClient.get(BASE_PATH + "/hierarchy(handlingUnitIDChar32=" + q(sChar32) + ",handlingUnitOrigin=" + q(sOrigin) + ")")
                            .then(function (oHier) { if (!fnOutdated()) oModel.setProperty("/tree", buildTree(oHier.Nodes)); })
                            .catch(function () { /* tree failure must not blank the page */ }));
                    }
                    if (sVenum) {
                        aTasks.push(ODataClient.get(BASE_PATH + "/serials(handlingUnitInternalNumber=" + q(sVenum) + ")")
                            .then(function (oSer) { if (!fnOutdated()) oModel.setProperty("/serials", oSer.Items || []); })
                            .catch(function () { /* serials via RFC are optional; detail stays usable without them */ }));
                    }
                    return Promise.all(aTasks).then(function () {
                        if (fnOutdated()) { return false; }
                        oModel.setProperty("/busy", false);
                        return bLoaded;
                    });
                });
        },

        _afterWrite: function (sTextKey, aArgs) {
            MessageToast.show(this.getText(sTextKey, aArgs));
            this._load();
        },

        _writeError: function (oError) {
            var oModel = this.getModel("huDetail");
            oModel.setProperty("/busy", false);
            oModel.setProperty("/messageType", "Error");
            oModel.setProperty("/message", (oError && oError.message) || this.getText("huActionError"));
        },

        /** True when the change is or may be saved: shows why and reloads the page, unless another one was opened meanwhile. */
        _showMoveError: function (sHu, sId, sKey, oError) {
            var sClosing = this.closingChangeError(this._oWriteKeys, sId, sKey, oError);
            if (!sClosing) { return false; }
            MessageBox.error(sClosing);
            if (sHu === this._sHu) { this._load(); }
            return true;
        },

        // Pack item (CAP action pack -> BAPI_HU_PACK + commit). Plant / SLoc prefilled from the header, else the first item.
        onOpenPack: function () {
            return this.openUnlocked(this._oWriteKeys, this._sHu + "|pack", this._load.bind(this), this._openPack.bind(this));
        },

        _openPack: function () {
            var oView = this.getView();
            var oHeader = this.getModel("huDetail").getProperty("/header") || {};
            var oFirst = (this.getModel("huDetail").getProperty("/items") || [])[0] || {};
            this.getModel("huPack").setData({
                material: "", quantity: "", unit: oFirst.Unit || "", batch: "",
                plant: oHeader.Plant || oFirst.Plant || "", storageLocation: oHeader.StorageLocation || oFirst.StorageLocation || "",
                busy: false, error: ""
            });
            if (!this._pPackDialog) {
                this._pPackDialog = Fragment.load({
                    id: oView.getId(),
                    name: "saps4hana.fiori.modules.wm.handling-unit.view.PackHandlingUnitItemDialog",
                    controller: this
                }).then(function (oDialog) {
                    oView.addDependent(oDialog);
                    return oDialog;
                });
            }
            this._pPackDialog.then(function (oDialog) { oDialog.open(); });
        },

        onCancelPack: function () {
            this._pPackDialog.then(function (oDialog) { oDialog.close(); });
        },

        onSubmitPack: function () {
            var oModel = this.getModel("huPack");
            var o = oModel.getData();
            var sHu = this._sHu;
            var sId = sHu + "|pack";
            var sKey = this._oWriteKeys.get(sId);
            oModel.setProperty("/busy", true);
            oModel.setProperty("/error", "");
            ODataClient.post(BASE_PATH + "/pack", {
                handlingUnitExternalID: sHu, material: o.material, quantity: Number(o.quantity), unit: o.unit,
                batch: o.batch, plant: o.plant, storageLocation: o.storageLocation
            }, { "Idempotency-Key": sKey }).then(function () {
                this._oWriteKeys.saved(sId, sKey);
                this._pPackDialog.then(function (oDialog) { oDialog.close(); });
                this._afterWrite("huPackOk", [o.quantity, o.unit, o.material]);
            }.bind(this)).catch(function (oError) {
                if (this._showMoveError(sHu, sId, sKey, oError)) {
                    this.onCancelPack();
                } else {
                    oModel.setProperty("/error", (oError && oError.message) || this.getText("huPackError"));
                }
            }.bind(this)).then(function () { oModel.setProperty("/busy", false); });
        },

        // Unpack one item row (CAP action unpack -> BAPI_HU_UNPACK + commit), after confirmation.
        onUnpack: function (oEvent) {
            var oRow = oEvent.getSource().getBindingContext("huDetail").getObject();
            var sId = this._sHu + "|unpack|" + oRow.HandlingUnitItem;
            return this.openUnlocked(this._oWriteKeys, sId, this._load.bind(this), this._confirmUnpack.bind(this, sId, oRow.HandlingUnitItem));
        },

        _confirmUnpack: function (sId, sItem) {
            // Read again: the page may have been reloaded, and the item may be gone.
            var oRow = (this.getModel("huDetail").getProperty("/items") || []).find(function (o) { return o.HandlingUnitItem === sItem; });
            if (!oRow) { return; }
            var sHu = this._sHu;
            var oHeader = this.getModel("huDetail").getProperty("/header") || {};
            var that = this;
            MessageBox.confirm(this.getText("huUnpackConfirm", [oRow.Quantity, oRow.Unit, oRow.Material]), {
                onClose: function (sAction) {
                    if (sAction !== MessageBox.Action.OK) { return; }
                    var sKey = that._oWriteKeys.get(sId);
                    that.getModel("huDetail").setProperty("/busy", true);
                    ODataClient.post(BASE_PATH + "/unpack", {
                        handlingUnitExternalID: sHu, item: String(oRow.HandlingUnitItem), material: oRow.Material,
                        quantity: oRow.Quantity, unit: oRow.Unit, batch: oRow.Batch || "",
                        plant: oRow.Plant || oHeader.Plant, storageLocation: oRow.StorageLocation || oHeader.StorageLocation
                    }, { "Idempotency-Key": sKey }).then(function () {
                        that._oWriteKeys.saved(sId, sKey);
                        that._afterWrite("huUnpackOk", [oRow.Material]);
                    }).catch(function (oError) {
                        if (!that._showMoveError(sHu, sId, sKey, oError)) { that._writeError(oError); }
                    });
                }
            });
        },

        // Delete the (empty) HU (CAP action remove -> BAPI_HU_DELETE + commit), after a warning; then back to the list.
        onDelete: function () {
            var that = this;
            MessageBox.warning(this.getText("huDeleteConfirm", [this._sHu]), {
                actions: [MessageBox.Action.DELETE, MessageBox.Action.CANCEL],
                emphasizedAction: MessageBox.Action.DELETE,
                onClose: function (sAction) {
                    if (sAction !== MessageBox.Action.DELETE) { return; }
                    that.getModel("huDetail").setProperty("/busy", true);
                    ODataClient.post(BASE_PATH + "/remove", { handlingUnitExternalID: that._sHu }).then(function () {
                        MessageToast.show(that.getText("huDeleteOk", [that._sHu]));
                        that.getModel("huDetail").setProperty("/busy", false);
                        // replace the history entry: browser Back must not reopen the deleted HU (SAP would answer 404)
                        that.getRouter().navTo("wmHandlingUnits", {}, true);
                    }).catch(that._writeError.bind(that));
                }
            });
        },

        onExpandAll: function () {
            this.byId("huTree").expandToLevel(99);
        },

        onCollapseAll: function () {
            this.byId("huTree").collapseAll();
        }
        // Back navigation is owned by the ShellBar (App.controller.onNavButtonPressed → wmHandlingUnits).
    });
});
