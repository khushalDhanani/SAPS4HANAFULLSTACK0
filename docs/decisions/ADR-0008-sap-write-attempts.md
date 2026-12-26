# ADR-0008: Common record of SAP write attempts (`TransactionAttempt`)

## Status
**Accepted** (2026-12-17) by the repository owner. Implemented in `srv/common/transactionAttempt.js`; PM notifications
use `NotificationAudit`.

## Context
Each create flow handled a repeated request and a lost SAP answer in its own way. A purchase order had no protection
against a second create and no read-back, and a sales order whose read-back failed was reported as saved.

## Decision
- One shared table of write attempts. A create claims its request key there before SAP is called.
- Outcomes: `CONFIRMED`, `REJECTED`, `UNCERTAIN` and, after a check by a person, `RECONCILED_FOUND` or `RECONCILED_NOT_FOUND`.
- A create is confirmed only after a read-back from SAP.
- The app never posts again by itself. Unresolved attempts are settled by hand
  ([unresolved-sap-writes.md](../runbooks/unresolved-sap-writes.md); decision 2026-12-18).

## Rejected
- **Fix each flow separately:** this had already produced the differences.
- **An external workflow engine:** too heavy for a single host.
