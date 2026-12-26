/**
 * Application data model (docs/decisions/ADR-0002-application-data-classes.md).
 *
 * S/4HANA is the system of record for business documents; none is stored here as a master copy.
 * This model holds the app's own data: the authorization store, the PM notification audit and
 * admin monitoring state. It is a required runtime dependency: without it every authorization
 * check denies (403).
 */

namespace saps4hana.fullstack;

// Lock notifications (dedupe and last seen lock state), until an SAP table replaces them
using from './admin/user-lock';

// Password expiry monitoring (snapshots, milestone tracking, health monitor)
using from './admin/password-expiry';

// PM Notification idempotency, reconciliation, and audit markers
using from './pm/maintenance-notification';

// SAP write attempts: idempotency key, outcome (M2 transaction pattern)
using from './tx/transaction-attempt';

// PM Supplier Drawing & Tag Number management + audit log
using from './pm/supplier-drawing';

// Authorization store: read on every request; XSUAA scopes and this store together decide access.
using from './auth/authorization-schema';

// Signed-in sessions without the SAP password, so a restart does not sign users out (self-hosted only)
using from './auth/app-session';

// Failed sign-in throttle counters, so a restart does not reset brute-force/SAP-lock limits (SD-08)
using from './auth/app-login-throttle';

// Unused tables of the removed AI feature; they stay because CAP cannot drop a table (see the file)
using from './ai/agent-session';
