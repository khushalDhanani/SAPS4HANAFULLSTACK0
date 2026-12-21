sap.ui.define([], function () {
    "use strict";

    // Item row -> { material, values }: what SAP filled in for which material. Kept outside the row, so it is never sent.
    var oFilledRows = new WeakMap();

    /**
     * Sets the material of an item row in a create form. Values SAP filled in for the previous material are taken out,
     * and the answer of a lookup only reaches the row it was asked for, also when rows were deleted meanwhile.
     */
    var MaterialRow = {
        /**
         * @param {sap.ui.model.json.JSONModel} oModel form model with an /items list
         * @param {string} sPath path of the row
         * @param {{ material: string, data: Object, fields: string[], read: Function, apply: Function }} oOptions
         *   data: values already known; fields: filled from the material; read: looks the material up (optional);
         *   apply(sRowPath, oData): writes the values into the row
         * @returns {Promise<boolean>} true when the lookup filled the row
         */
        setRowMaterial: function (oModel, sPath, oOptions) {
            var oRow = oModel.getProperty(sPath);
            if (!oRow) return Promise.resolve(false);

            var oFilled = oFilledRows.get(oRow);
            if (oFilled && oFilled.material !== oOptions.material) {
                Object.keys(oFilled.values).forEach(function (sField) {
                    if (oRow[sField] === oFilled.values[sField]) {
                        oModel.setProperty(sPath + "/" + sField, "");
                    }
                });
                oFilledRows.delete(oRow);
            }
            oModel.setProperty(sPath + "/Material", oOptions.material);

            function apply(sRowPath, oData) {
                oOptions.apply(sRowPath, oData);
                var oValues = {};
                oOptions.fields.forEach(function (sField) {
                    if (oRow[sField]) oValues[sField] = oRow[sField];
                });
                oFilledRows.set(oRow, { material: oRow.Material, values: oValues });
            }

            if (oOptions.data) apply(sPath, oOptions.data);
            if (!oOptions.read) return Promise.resolve(false);

            var sAsked = oRow.Material;
            return oOptions.read().then(function (oData) {
                var iRow = (oModel.getProperty("/items") || []).indexOf(oRow);
                if (!oData || iRow === -1 || oRow.Material !== sAsked) return false;
                apply("/items/" + iRow, oData);
                return true;
            });
        }
    };

    if (typeof module !== "undefined" && module.exports) {
        module.exports = MaterialRow;
    }
    return MaterialRow;
});
