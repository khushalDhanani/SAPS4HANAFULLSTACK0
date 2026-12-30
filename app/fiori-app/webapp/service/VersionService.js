sap.ui.define([], function () {
    "use strict";

    // The commit this file was built from. The Dockerfile puts it in the place of the text; without a commit
    // (development) there is nothing to compare.
    var OWN_VERSION = "@@APP_COMMIT@@";
    var CHECK_INTERVAL_MS = 5 * 60 * 1000;

    return {
        /**
         * Compares the version of the files in this tab with the server's: now, every 5 minutes, and when the tab
         * becomes visible. Asks without the session cookie, so that an idle user's session still ends in time.
         *
         * @param {function(boolean)} fnAnswer gets whether the server runs another version; not called without an answer
         */
        watch: function (fnAnswer) {
            if (!/^[0-9a-f]{40}$/.test(OWN_VERSION)) return;
            var fnCheck = function () {
                if (document.visibilityState === "hidden") return;
                fetch("/version", { credentials: "omit", cache: "no-store" }).then(function (oResponse) {
                    return oResponse.ok ? oResponse.json() : {};
                }).then(function (oServer) {
                    if (oServer.version) fnAnswer(oServer.version !== OWN_VERSION);
                }).catch(function () { /* offline or between two versions: asked again later */ });
            };
            fnCheck();
            setInterval(fnCheck, CHECK_INTERVAL_MS);
            document.addEventListener("visibilitychange", fnCheck);
        }
    };
});
