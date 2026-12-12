sap.ui.define([], function () {
    "use strict";

    // Explicit browser opt-in: sessionStorage.setItem("saps4hana_login_perf_enabled", "1").
    var ENABLE_KEY = "saps4hana_login_perf_enabled";
    var JOURNEY_KEY = "saps4hana_login_perf_journey";
    var START_KEY = "saps4hana_login_perf_started_at";
    var HEADER = "X-Login-Diagnostic-Id";

    function _storage() {
        try { return typeof window !== "undefined" ? window.sessionStorage : null; } catch (e) { return null; }
    }

    function isEnabled() {
        var storage = _storage();
        try { return Boolean(storage && storage.getItem(ENABLE_KEY) === "1"); } catch (e) { return false; }
    }

    function _uuid() {
        if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
        return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (c) {
            var r = Math.random() * 16 | 0;
            return (c === "x" ? r : (r & 3 | 8)).toString(16);
        });
    }

    function journeyId() {
        if (!isEnabled()) return null;
        var storage = _storage();
        try {
            var id = storage && storage.getItem(JOURNEY_KEY);
            return id && /^[0-9a-f-]{36}$/i.test(id) ? id : null;
        } catch (e) { return null; }
    }

    function beginJourney() {
        if (!isEnabled()) return null;
        var storage = _storage();
        if (!storage) return null;
        var id = _uuid();
        try {
            storage.setItem(JOURNEY_KEY, id);
            storage.setItem(START_KEY, String(Date.now()));
            return id;
        } catch (e) { return null; }
    }

    function headers() {
        var id = journeyId();
        return id ? { "X-Login-Diagnostic-Id": id } : {};
    }

    function start(operation) {
        return { operation: operation, at: (typeof performance !== "undefined" ? performance.now() : Date.now()) };
    }

    function _write(event) {
        try {
            if (typeof console !== "undefined" && typeof console.info === "function") console.info("[login_perf] " + JSON.stringify(event));
        } catch (e) { /* diagnostics must never affect authentication */ }
    }

    function record(operation, started, outcome, details) {
        if (!isEnabled() || !journeyId() || !started) return;
        var now = typeof performance !== "undefined" ? performance.now() : Date.now();
        var event = {
            event: "login_perf",
            journey_id: journeyId(),
            operation: operation,
            started_at: new Date(Date.now() - Math.max(0, now - started.at)).toISOString(),
            ended_at: new Date().toISOString(),
            duration_ms: Number(Math.max(0, now - started.at).toFixed(2)),
            outcome: outcome || "success",
            timed_out: Boolean(details && details.timedOut) || Boolean(details && details.statusCode === 504),
            status_code: details && Number.isInteger(details.statusCode) ? details.statusCode : null,
            error_category: details && details.errorCategory ? details.errorCategory :
                (details && details.statusCode === 504 ? "timeout" :
                    (details && details.statusCode >= 500 ? "http_5xx" :
                        (details && details.statusCode >= 400 ? "http_4xx" : (outcome === "success" ? null : "unknown"))))
        };
        if (details && Number.isInteger(details.statusCode)) event.status_code = details.statusCode;
        if (details && details.errorCategory) event.error_category = details.errorCategory;
        if (details && details.timedOut === true) event.timed_out = true;
        // Never include URLs, request bodies, response bodies, user identifiers, or Error objects.
        _write(event);
    }

    function markReloadStart() {
        if (!isEnabled() || !journeyId()) return;
        var storage = _storage();
        try { if (storage) storage.setItem(START_KEY, String(Date.now())); } catch (e) { /* optional diagnostic state */ }
    }

    function completeBootstrap(outcome) {
        if (!isEnabled() || !journeyId()) return;
        var storage = _storage();
        try {
            var startedAt = Number(storage && storage.getItem(START_KEY));
            if (Number.isFinite(startedAt) && startedAt > 0) {
                var now = Date.now();
                var event = {
                    event: "login_perf",
                    journey_id: journeyId(),
                    operation: "frontend.login_to_bootstrap_complete",
                    started_at: new Date(startedAt).toISOString(),
                    ended_at: new Date(now).toISOString(),
                    duration_ms: Math.max(0, now - startedAt),
                    outcome: outcome || "success",
                    timed_out: false,
                    status_code: null,
                    error_category: null
                };
                _write(event);
            }
            storage.removeItem(JOURNEY_KEY);
            storage.removeItem(START_KEY);
        } catch (e) { /* diagnostic state must not affect authentication */ }
    }

    function clearJourney() {
        var storage = _storage();
        try {
            if (storage) {
                storage.removeItem(JOURNEY_KEY);
                storage.removeItem(START_KEY);
            }
        } catch (e) { /* diagnostic state must not affect authentication */ }
    }

    function errorDetails(err) {
        var status = Number(err && (err.status || err.statusCode));
        var code = String(err && err.code || "").toUpperCase();
        var timedOut = Boolean(err && (err.timedOut || err.name === "TimeoutError" || /TIMEOUT|ETIMEDOUT/.test(code)));
        var category = timedOut ? "timeout" :
            (status >= 400 && status < 500 ? "http_4xx" :
                (status >= 500 ? "http_5xx" : (/ECONN|NETWORK|SOCKET/.test(code) ? "network" : "unknown")));
        return { timedOut: timedOut, errorCategory: category, statusCode: Number.isInteger(status) ? status : undefined };
    }

    return {
        HEADER: HEADER,
        isEnabled: isEnabled,
        journeyId: journeyId,
        beginJourney: beginJourney,
        headers: headers,
        start: start,
        record: record,
        markReloadStart: markReloadStart,
        completeBootstrap: completeBootstrap,
        clearJourney: clearJourney,
        errorDetails: errorDetails
    };
});
