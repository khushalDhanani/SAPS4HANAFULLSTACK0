sap.ui.define([
    "sap/m/MessageBox"
], function (MessageBox) {
    "use strict";

    // The server knows the outcome of the earlier request, so the next one is a new request.
    var DONE = ["REQUEST_ALREADY_SAVED", "REQUEST_SETTLED"];
    // SAP may have saved the change. Only the user can find out, so no reload lifts this block.
    var OPEN = ["SAP_WRITE_NOT_CONFIRMED", "SAP_READBACK_UNCONFIRMED"];

    /**
     * The Idempotency-Key of each change on a page that serves many objects. A key stays until its outcome is known, also
     * when the dialog is closed or another object is opened: a new key would let the same change be booked twice.
     *
     * @param {function(): string} fnNewKey creates a key
     */
    function WriteKeys(fnNewKey) {
        this._fnNewKey = fnNewKey;
        this._mEntries = {};
    }

    /** @param {string} sId object and action, e.g. "4000001|addComponent" */
    WriteKeys.prototype.get = function (sId) {
        if (!this._mEntries[sId]) { this._mEntries[sId] = { key: this._fnNewKey(), blocked: false }; }
        return this._mEntries[sId].key;
    };

    WriteKeys.prototype.isBlocked = function (sId) {
        return !!(this._mEntries[sId] && this._mEntries[sId].blocked);
    };

    /** The change was saved. A late answer to an older key changes nothing. */
    WriteKeys.prototype.saved = function (sId, sKey) {
        if (this._mEntries[sId] && this._mEntries[sId].key === sKey) { delete this._mEntries[sId]; }
    };

    /**
     * @returns {string} "done" or "blocked": close the dialog and reload the page. "kept": the user may correct and send again.
     */
    WriteKeys.prototype.failed = function (sId, sKey, oError) {
        var sCode = (oError && oError.code) || "";
        if (DONE.indexOf(sCode) >= 0) {
            this.saved(sId, sKey);
            return "done";
        }
        if (OPEN.indexOf(sCode) >= 0) {
            if (this._mEntries[sId] && this._mEntries[sId].key === sKey) { this._mEntries[sId].blocked = true; }
            return "blocked";
        }
        return "kept";
    };

    /**
     * Before an action is opened: a blocked one needs fresh data from SAP and the user's word that they checked it.
     *
     * @param {string} sId object and action
     * @param {function(): Promise<boolean>} fnReload reloads the page, true when SAP answered
     * @param {string} sQuestion asks whether the user has checked SAP
     * @returns {Promise<boolean>} true when the action may be opened
     */
    WriteKeys.prototype.mayOpen = function (sId, fnReload, sQuestion) {
        if (!this.isBlocked(sId)) { return Promise.resolve(true); }
        return fnReload().then(function (bLoaded) {
            if (!bLoaded) { return false; }
            return new Promise(function (resolve) {
                MessageBox.warning(sQuestion, {
                    actions: [MessageBox.Action.YES, MessageBox.Action.NO],
                    emphasizedAction: MessageBox.Action.NO,
                    onClose: function (sAction) {
                        var bChecked = sAction === MessageBox.Action.YES;
                        if (bChecked) { delete this._mEntries[sId]; }
                        resolve(bChecked);
                    }.bind(this)
                });
            }.bind(this));
        }.bind(this));
    };

    return WriteKeys;
});
