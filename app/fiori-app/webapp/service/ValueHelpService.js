sap.ui.define([
    "sap/ui/model/Filter",
    "sap/ui/model/FilterOperator",
    "sap/m/TableSelectDialog",
    "sap/m/Column",
    "sap/m/ColumnListItem",
    "sap/m/ObjectIdentifier",
    "sap/m/Text",
    "saps4hana/fiori/service/valuehelp/InquiryTypeValueHelpDialog",
    "saps4hana/fiori/service/valuehelp/MaterialValueHelpDialog",
    "saps4hana/fiori/service/ODataClient"
], function (Filter, FilterOperator, TableSelectDialog, Column, ColumnListItem, ObjectIdentifier, Text, InquiryTypeValueHelpDialog, MaterialValueHelpDialog, ODataClient) {
    "use strict";

    var oValueHelpConfig = {
        "/DocumentTypeVH": { title: "Select Document Type", key: "PurchasingDocumentType", desc: "PurchasingDocumentType_Text" },
        "/CompanyCodeVH": { title: "Select Company Code", key: "CompanyCode", desc: "CompanyCodeName", info: "CompanyCode" },
        "/PurchasingOrgVH": { title: "Select Purchasing Org", key: "PurchasingOrganization", desc: "PurchasingOrganizationName" },
        "/PurchasingGroupVH": { title: "Select Purchasing Group", key: "PurchasingGroup", desc: "PurchasingGroupName", info: "FaxNumber" },
        "/SupplierVH": { title: "Select Supplier", key: "Supplier", desc: "SupplierName", info: "CompanyCode" },
        "/CurrencyVH": { title: "Select Currency", key: "Currency", desc: "Currency_Text" },
        "/IncotermsClassificationVH": { title: "Select Incoterms", key: "IncotermsClassification", desc: "IncotermsClassificationName" },
        "/PaymentTermsVH": { title: "Select Payment Terms", key: "PaymentTerms", desc: "PaymentTermsName" },
        // searchInfo false: the unit of measure is shown but never searched (SAP rejects contains() on a 3-char unit field)
        "/MaterialVH": { title: "Select Material", key: "Material", desc: "MaterialName", descAlt: "Material_Text", info: "MaterialBaseUnit", searchInfo: false },
        "/MaterialGroupVH": { title: "Select Material Group", key: "MaterialGroup", desc: "MaterialGroupName" },
        "/PlantVH": { title: "Select Plant", key: "Plant", desc: "PlantName", info: "PurchasingOrganization" },
        "/StorageLocationVH": { title: "Select Storage Location", key: "StorageLocation", desc: "StorageLocationName", info: "Plant" },
        "/UnitOfMeasureVH": { title: "Select Unit of Measure", key: "UnitOfMeasure", desc: "UnitOfMeasure_Text" },
        "/TaxCodeVH": { title: "Select Tax Code", key: "TaxCode", desc: "TaxCode_Text" },
        "/ItemCategoryVH": { title: "Select Item Category", key: "PurchasingDocumentItemCategory", desc: "PurgDocItemCategoryName" },
        "/AcctAssignmentCategoryVH": { title: "Select Account Assignment Category", key: "AccountAssignmentCategory", desc: "AcctAssignmentCategoryName" },
        "/SalesInquiryTypeVH": { title: "Select Inquiry Type", key: "SalesDocumentType", desc: "SalesDocumentTypeName", descAlt: "SalesDocumentType_Text" },
        "/SalesOrderTypeVH": { title: "Select Order Type", key: "SalesOrderType", desc: "SalesOrderTypeName" },
        "/SalesOrganizationVH": { title: "Select Sales Organization", key: "SalesOrganization", desc: "SalesOrganization_Text" },
        "/DistributionChannelVH": { title: "Select Distribution Channel", key: "DistributionChannel", desc: "DistributionChannelName", info: "SalesOrganization", searchInfo: false },
        "/DivisionVH": { title: "Select Division", key: "Division", desc: "DivisionName", info: "SalesOrganization", searchInfo: false },
        "/SoldToPartyVH": { title: "Select Sold-to Party", key: "Customer", desc: "CustomerName" },
        "/CustomerVH": { title: "Select Customer", key: "Customer", desc: "CustomerName" },
        "/ContactPersonVH": { title: "Select Contact Person", key: "ContactPerson", desc: "FullName", descAlt: "LastName", info: "Customer" },
        "/CustomerGroup2VH": { title: "Select Customer Group 2", key: "CustomerGroup2", desc: "CustomerGroup2Name" },
        "/OrderTypeVH": { title: "Select Order Type", key: "OrderType", desc: "OrderTypeName", info: "OrderCategory" }
    };

    function resolveTitleAndContext(sPath, oConf, aActiveContextFilters) {
        var sDialogTitle = oConf.title;
        var aFilters = aActiveContextFilters;

        if (sPath === "/SupplierVH") {
            var bHasZDom = aFilters.some(function (f) {
                return f && f.sPath === "SupplierAccountGroup" && (f.oValue1 === "ZDOM" || f.sValue === "ZDOM");
            });
            var bHasZInt = aFilters.some(function (f) {
                return f && f.sPath === "SupplierAccountGroup" && (f.oValue1 === "ZINT" || f.sValue === "ZINT");
            });
            if (bHasZDom) {
                sDialogTitle = "Select Domestic Supplier";
            } else if (bHasZInt) {
                sDialogTitle = "Select Supplying Plant / Internal Site";
            }
        } else if (sPath === "/CompanyCodeVH") {
            sDialogTitle = "Select Company Code (1000 / 2000)";
        } else if (sPath === "/PurchasingGroupVH") {
            var bHas100 = aFilters.some(function (f) {
                return f && f.sPath === "PurchasingGroup" && (f.oValue1 === "1" || f.sValue === "1");
            });
            if (bHas100) {
                sDialogTitle = "Select Purchasing Group (100 Series)";
            }
        } else if (sPath === "/SoldToPartyVH" || sPath === "/CustomerVH") {
            var aAreaTokens = [];
            var aFiltered = [];
            aFilters.forEach(function (f) {
                if (f && (f.sPath === "SalesOrganization" || f.sPath === "SalesOrg")) {
                    aAreaTokens.push(f.oValue1 || f.sValue);
                } else if (f && (f.sPath === "DistributionChannel" || f.sPath === "DistChannel")) {
                    aAreaTokens.push(f.oValue1 || f.sValue);
                } else if (f && (f.sPath === "Division" || f.sPath === "OrganizationDivision")) {
                    aAreaTokens.push(f.oValue1 || f.sValue);
                } else {
                    aFiltered.push(f);
                }
            });
            if (aAreaTokens.length > 0) {
                sDialogTitle = (sPath === "/CustomerVH" ? "Select Ship-to Party" : "Select Sold-to Party") +
                    " (Sales Area: " + aAreaTokens.join(" / ") + ")";
            }
            aFilters = aFiltered;
        }

        return { title: sDialogTitle, filters: aFilters };
    }

    var oTemplateInfoMap = {
        "/MaterialVH": "{= ${MaterialType} ? (${MaterialType} + (${MaterialBaseUnit} ? ' • ' + ${MaterialBaseUnit} : '')) : (${MaterialBaseUnit} || '') }",
        "/SupplierVH": "{= (${SupplierAccountGroup} === 'ZDOM' ? 'Domestic • ' : (${SupplierAccountGroup} === 'ZINT' ? 'Internal Plant • ' : '')) + (${CompanyCode} ? 'CoCode ' + ${CompanyCode} : '') }",
        "/CompanyCodeVH": "{= ${CompanyCode} === '1000' ? 'Domestic (AIL)' : (${CompanyCode} === '2000' ? 'Domestic (ASCL)' : '') }",
        "/PlantVH": "{= ${PurchasingOrganization} ? 'PurchOrg ' + ${PurchasingOrganization} : '' }",
        "/StorageLocationVH": "{= ${Plant} ? 'Plant ' + ${Plant} : '' }",
        // The same channel or division exists once per sales area: the area tells the rows apart.
        "/DistributionChannelVH": "{= ${SalesOrganization} ? 'Sales Org ' + ${SalesOrganization} : '' }",
        "/DivisionVH": "{= ${SalesOrganization} ? 'Sales Org ' + ${SalesOrganization} + ' • Channel ' + ${DistributionChannel} : '' }",
        "/PurchasingGroupVH": "{= ${FaxNumber} ? ${FaxNumber} : '' }",
        "/OrderTypeVH": "{= ${OrderCategory} ? 'Cat ' + ${OrderCategory} : '' }"
    };

    function buildTemplateInfo(sCleanPath, oConf) {
        if (!oConf.info) return undefined;
        return oTemplateInfoMap[sCleanPath] || ("{" + oConf.info + "}");
    }

    return {
        getConfig: function (sPath) {
            if (!sPath) return undefined;
            var sCleanPath = sPath.indexOf(">") !== -1 ? sPath.substring(sPath.indexOf(">") + 1) : sPath;
            return oValueHelpConfig[sCleanPath] || oValueHelpConfig[sPath];
        },

        openValueHelp: function (oView, oInput, fnCallback, aInitialFilters) {
            var oBinding = oInput.getBinding("suggestionRows") || oInput.getBinding("suggestionItems");
            if (!oBinding) return;

            var sPath = oBinding.getPath();
            var oConf = this.getConfig(sPath);
            if (!oConf) return;

            var oModel = oBinding.getModel() || (oView && (oView.getModel("salesOrder") || oView.getModel("salesInquiry"))) || oInput.getModel();
            var aActiveContextFilters = Array.isArray(aInitialFilters) ? aInitialFilters.slice() : [];

            if (sPath === "/SalesInquiryTypeVH") {
                this._openInquiryTypeValueHelp(oView, oInput, oModel, sPath, aActiveContextFilters, fnCallback);
                return;
            }

            if (sPath === "/MaterialVH" && MaterialValueHelpDialog && typeof MaterialValueHelpDialog.open === "function") {
                MaterialValueHelpDialog.open(oView, oInput, oModel, sPath, oConf, aActiveContextFilters, fnCallback);
                return;
            }

            var resolved = resolveTitleAndContext(sPath, oConf, aActiveContextFilters);
            var sDialogTitle = resolved.title;
            aActiveContextFilters = resolved.filters;

            var sCleanPath = sPath.indexOf(">") !== -1 ? sPath.substring(sPath.indexOf(">") + 1) : sPath;
            var sDescTemplate = oConf.descAlt ? "{= ${" + oConf.desc + "} || ${" + oConf.descAlt + "} || '' }" : "{" + oConf.desc + "}";
            var sInfoTemplate = buildTemplateInfo(sCleanPath, oConf);

            var aColumns = [
                new Column({ width: "10rem", header: new Text({ text: "Code" }) }),
                new Column({ minScreenWidth: "Tablet", demandPopin: true, header: new Text({ text: "Description" }) })
            ];
            var aCells = [
                new ObjectIdentifier({ title: "{" + oConf.key + "}" }),
                new Text({ text: sDescTemplate })
            ];
            if (sInfoTemplate) {
                aColumns.push(new Column({ width: "12rem", minScreenWidth: "Tablet", demandPopin: true, header: new Text({ text: "Details" }) }));
                aCells.push(new Text({ text: sInfoTemplate }));
            }

            var oSelectDialog = new TableSelectDialog({
                title: sDialogTitle,
                contentWidth: sInfoTemplate ? "48rem" : "44rem",
                busyIndicatorDelay: 0,
                growing: true,
                growingThreshold: 50,
                columns: aColumns,
                search: function (oSearchEvent) {
                    var sValue = oSearchEvent.getParameter("value");
                    var aSearchFilters = [];

                    if (sValue && String(sValue).trim() !== "") {
                        var aOrFilters = [
                            new Filter(oConf.key, FilterOperator.Contains, sValue),
                            new Filter(oConf.desc, FilterOperator.Contains, sValue)
                        ];
                        if (oConf.descAlt) {
                            aOrFilters.push(new Filter(oConf.descAlt, FilterOperator.Contains, sValue));
                        }
                        aSearchFilters.push(new Filter({ filters: aOrFilters, and: false }));
                    }

                    var aAllFilters = aSearchFilters.concat(aActiveContextFilters);
                    oSearchEvent.getSource().getBinding("items").filter(aAllFilters);
                },
                confirm: function (oConfirmEvent) {
                    var oSelectedItem = oConfirmEvent.getParameter("selectedItem");
                    if (oSelectedItem) {
                        var oBindingContext = oSelectedItem.getBindingContext();
                        var aItemCells = typeof oSelectedItem.getCells === "function" ? oSelectedItem.getCells() : [];
                        var sKey = (aItemCells[0] && typeof aItemCells[0].getTitle === "function" && aItemCells[0].getTitle()) ||
                            (aItemCells[0] && typeof aItemCells[0].getText === "function" && aItemCells[0].getText()) ||
                            (typeof oSelectedItem.getTitle === "function" && oSelectedItem.getTitle()) ||
                            (oBindingContext && typeof oBindingContext.getProperty === "function" && oBindingContext.getProperty(oConf.key)) || "";
                        var sDesc = (aItemCells[1] && typeof aItemCells[1].getText === "function" && aItemCells[1].getText()) ||
                            (typeof oSelectedItem.getDescription === "function" && oSelectedItem.getDescription()) || "";
                        oInput.setValue(sKey);
                        var oValBinding = oInput.getBinding("value");
                        if (oValBinding) {
                            oValBinding.setValue(sKey);
                        }

                        var oSelectedData = null;
                        if (oBindingContext) {
                            try {
                                oSelectedData = oBindingContext.getObject();
                            } catch {
                                oSelectedData = null;
                            }
                            // One dialog serves customers, materials, units and more, so most of the fields below do
                            // not exist on the selected entity. The row object already holds every loaded property;
                            // asking an OData V4 context for a property it does not have logs "Failed to drill-down"
                            // for each one. getProperty is therefore only the fallback when no row object was returned.
                            var bHasRowObject = !!oSelectedData && typeof oSelectedData === "object";
                            if (!bHasRowObject) {
                                oSelectedData = {};
                            }
                            var fnProp = function (sName) {
                                return bHasRowObject ? undefined : oBindingContext.getProperty(sName);
                            };

                            oSelectedData.Customer = oSelectedData.Customer || fnProp("Customer") || sKey;
                            oSelectedData.CustomerName = oSelectedData.CustomerName || fnProp("CustomerName") || sDesc || "";
                            oSelectedData.OrganizationBPName1 = oSelectedData.OrganizationBPName1 || fnProp("OrganizationBPName1") || "";
                            oSelectedData.CityName = oSelectedData.CityName || fnProp("CityName") || "";
                            oSelectedData.Country = oSelectedData.Country || fnProp("Country") || "";
                            oSelectedData.SupplierAccountGroup = oSelectedData.SupplierAccountGroup || fnProp("SupplierAccountGroup") || "";

                            oSelectedData.Material = oSelectedData.Material || fnProp("Material") || sKey;
                            oSelectedData.MaterialName = oSelectedData.MaterialName || fnProp("MaterialName") || fnProp("Material_Text") || sDesc || "";
                            oSelectedData.Material_Text = oSelectedData.Material_Text || fnProp("Material_Text") || fnProp("MaterialName") || sDesc || "";
                            oSelectedData.MaterialBaseUnit = oSelectedData.MaterialBaseUnit || fnProp("MaterialBaseUnit") || "";
                            oSelectedData.Plant = oSelectedData.Plant || fnProp("Plant") || "";
                            oSelectedData.MaterialGroup = oSelectedData.MaterialGroup || fnProp("MaterialGroup") || "";
                            oSelectedData.MaterialType = oSelectedData.MaterialType || fnProp("MaterialType") || "";

                            oSelectedData.UnitOfMeasure = oSelectedData.UnitOfMeasure || fnProp("UnitOfMeasure") || sKey;
                            oSelectedData.UnitOfMeasure_Text = oSelectedData.UnitOfMeasure_Text || fnProp("UnitOfMeasure_Text") || sDesc || "";
                        }

                        if (typeof fnCallback === "function") {
                            fnCallback(sKey, oSelectedItem, oSelectedData);
                        }
                    }
                    oSelectDialog.destroy();
                },
                cancel: function () {
                    oSelectDialog.destroy();
                }
            });

            // The rules of some document types allow no account assignment: the filter is then the empty category.
            if (sCleanPath === "/AcctAssignmentCategoryVH" && aActiveContextFilters.length === 1 && aActiveContextFilters[0].oValue1 === "") {
                oSelectDialog.setNoDataText("This document type allows no account assignment.");
            }

            if (oModel) {
                oSelectDialog.setModel(oModel);
                oSelectDialog.setModel(oModel, "salesInquiry");
                oSelectDialog.setModel(oModel, "salesOrder");
            }

            oSelectDialog.bindAggregation("items", {
                path: sCleanPath,
                filters: aActiveContextFilters,
                template: new ColumnListItem({
                    type: "Active",
                    cells: aCells
                })
            });
            if (ODataClient && typeof ODataClient.attachBindingUnauthorized === "function" && typeof oSelectDialog.getBinding === "function") {
                ODataClient.attachBindingUnauthorized(oSelectDialog.getBinding("items"));
            }

            if (oView && oView.addDependent) {
                oView.addDependent(oSelectDialog);
            }
            oSelectDialog.addStyleClass("sapUiSizeCompact");
            oSelectDialog.open();
        },

        _openInquiryTypeValueHelp: function (oView, oInput, oModel, sPath, aActiveContextFilters, fnCallback) {
            if (InquiryTypeValueHelpDialog && typeof InquiryTypeValueHelpDialog.open === "function") {
                InquiryTypeValueHelpDialog.open(oView, oInput, oModel, sPath, aActiveContextFilters, fnCallback);
            }
        },

        applySuggestionFilter: function (oInput, sValue, aContextFilters) {
            var oBinding = oInput.getBinding("suggestionRows") || oInput.getBinding("suggestionItems");
            if (!oBinding) return;

            var sPath = oBinding.getPath();
            var oConf = this.getConfig(sPath);
            if (!oConf) return;

            var aFilters = [];
            if (sValue && String(sValue).trim() !== "") {
                var aOrFilters = [
                    new Filter(oConf.key, FilterOperator.Contains, sValue),
                    new Filter(oConf.desc, FilterOperator.Contains, sValue)
                ];
                if (oConf.descAlt) {
                    aOrFilters.push(new Filter(oConf.descAlt, FilterOperator.Contains, sValue));
                }
                if (oConf.info && oConf.searchInfo !== false) {
                    aOrFilters.push(new Filter(oConf.info, FilterOperator.Contains, sValue));
                }
                aFilters.push(new Filter({
                    filters: aOrFilters,
                    and: false
                }));
            }

            if (Array.isArray(aContextFilters) && aContextFilters.length > 0) {
                aFilters = aFilters.concat(aContextFilters);
            }

            oBinding.filter(aFilters);
            // A prefilled field that has the focus opens its list as soon as entries arrive, so its list is read only on typing.
            if (oBinding.isSuspended()) oBinding.resume();
        }
    };
});
