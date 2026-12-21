namespace saps4hana.auth;

/**
 * Failed sign-in counters (SD-08), so a backend restart does not reset per-user, per-IP, or total
 * brute-force and SAP-lock protection counters (srv/auth/loginThrottle.js).
 * Additive table; written on the self-hosted stack when cds.db is connected.
 */
entity AppLoginThrottle {
    key throttleKey : String(160); // u:<user>, t:<user>, or ip:<address>
        count       : Integer;
        firstAt     : Int64;       // epoch milliseconds
        expiresAt   : Int64;       // epoch milliseconds
}
