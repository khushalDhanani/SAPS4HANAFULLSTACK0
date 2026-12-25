sap.ui.define([], function () {
    "use strict";

    /**
     * A text value for an OData URL, with its quotes: O'Brien becomes 'O''Brien'. A single apostrophe would end the text.
     *
     * @param {string} sValue
     * @returns {string}
     */
    return function (sValue) {
        return "'" + encodeURIComponent(String(sValue)).replace(/'/g, "''") + "'";
    };
});
