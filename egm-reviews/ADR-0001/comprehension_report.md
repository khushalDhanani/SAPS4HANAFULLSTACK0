# Stage 6: Comprehension Test

Target: `docs/decisions/ADR-0001-s4-centric-integration-facade.md`
FeatureRange: lines 1..66. DetailedRange: N/A.
Date: 2026-12-10
Reviewer: `egm-comprehension`, run directly in a fresh context, with no document standard and no context files. It read only the target.

## What this proposes

The original decision says the CAP backend of a Purchase Order Fiori app stores no data of its own. Two S/4HANA Gateway OData services are the only source of truth for POs, value-help master data, drafts and validation.

Three addenda then walk this back:
- **2026-09-14 (updated 2026-11-20):** adds an HDI container (`saps4hana-db`) for Goods Receipt posting attempts and admin monitoring state.
- **2026-11-21:** removes Goods Receipt, so the container now holds only user-lock and password-expiry monitoring state. The old attempt table stays until someone approves its cleanup.
- **2026-11-05:** the four lock-notification tables stay in the container "for now", and must move out when the application database is eventually removed.

So the current position seems to be: business documents are never stored locally, but a small HANA container holds admin monitoring state, and that container is itself expected to be retired later.

## How the existing system works, per this document

The app has three modules: approuter, a CAP `srv` module and a Fiori app. They are bound to XSUAA, Destination, Connectivity and HTML5 Application Repository services, and they reach S/4HANA live through Gateway services. Reads and writes fail when S/4HANA cannot be reached, and nothing is cached offline.

An HDI container deployed by `saps4hana-db-deployer` from `gen/db` now exists. Local development and tests use in-memory SQLite. Goods Issue and Goods Receipt features, along with a "dispatch queue", existed at some point and have been removed.

The scope seems to have grown well past Purchase Orders (sales documents, deliveries, journal entries, stock, batches, warehouse objects), but the document never says so directly.

The reviewer could not confidently paraphrase how the 2026-11-05 addendum relates to the rest of the document (see C1).

## Findings

### C1. 🔴 Blocker: a reader cannot tell whether the database is kept or removed
- **Citation:** "Addendum (2026-11-05): lock notification tables" (lines 64–66), and its relation to the 2026-11-21 addendum.
- **Problem:**
  - The addenda are out of date order. The 2026-11-05 addendum comes after the 2026-11-21 one, and the 2026-09-14 addendum carries a 2026-11-20 update.
  - The 2026-11-05 addendum says the tables "must move with the rest when the application database is removed". No other part of the document says the database is due to be removed, and the 2026-11-21 addendum says the container "is kept".
  - "The user" and "the rest" are not defined.

### C2. 🟡 Major: the status still says "Accepted" without any qualifier
- **Citation:** "## Status: **Accepted** (2026-09-05)".
- **Problem:** The addenda contradict "zero local database persistence" (line 19) and the Positive consequences (lines 27–28), but the status gives no hint of this. A reader who stops at the Decision gets the wrong picture.

### C3. 🟡 Major: the Compliance section was never updated
- **Citation:** "## Compliance" (lines 35–37); line 28, "Simplified Deployment Topology".
- **Problem:** Lines 50 and 61 mark some earlier claims as historical, but Compliance has no such note. It still describes a deployment without a database.

### C4. 🟡 Major: the scope grows without explanation
- **Citation:** the 2026-09-14 addendum, line 45: "purchase orders, sales documents, deliveries, journal entries, stock, batches and warehouse objects".
- **Problem:** The Context describes an app for "viewing and creating Purchase Orders", and nothing explains when or why the scope grew.

### C5. 🟡 Major: "the queue" is unclear
- **Citation:** the 2026-09-14 addendum, line 42 and lines 51–53: "legacy dispatch queue", "the queue", `getQueueSummary`, `StoreAvailable`, `QUEUED` / `FAILED`.
- **Problem:**
  - It is unclear whether "the queue" means the dispatch queue or the store of posting attempts.
  - The code names are not explained.
  - The text does not say what the 2026-11-20 update changed.

### C6. 🟡 Major: the reasoning for protection against double posting is missing
- **Citation:** the 2026-09-14 addendum: "durable application-level transactional integrity"; "double-posting protection".
- **Problem:** The addendum never says how storing attempts locally prevents double posting, or why S/4 alone couldn't. That is the core reason for overriding Option A.

### C7. 🟡 Major: the monitoring features are never described
- **Citation:** the 2026-11-21 addendum (line 59) and the 2026-11-05 addendum (line 66): "user lock notifications", "password expiry monitoring", "the lock monitor's four tables".
- **Problem:** The document does not say what these features detect, who is notified, or why their state must be stored rather than recomputed from SAP. The four tables are not named.

### C8. 🟢 Nit: the role of each service isn't stated
- **Citation:** line 19: `C_PURCHASEORDER_FS_SRV`, `MM_PUR_PO_MAINT_V2_SRV`.
- **Problem:** It doesn't say which service handles reads, writes, drafts or value helps.

### C9. 🟢 Nit: the empty schema file isn't explained
- **Citation:** line 9: "the schema file was empty"; line 36: "`db/schema.cds` is annotated".
- **Problem:** Why it needed a decision, and what annotation was added, are not stated.

### C10. 🟢 Nit: the description of the CAP layer is vague
- **Citation:** line 12: "intelligent integration and orchestration layer".

### C11. 🟢 Nit: terms are not explained
- **Citation:** HDI container, BTP, MTA, Movement 101, "specific middleware services", AGENTS.md.

### C12. 🟢 Nit: the owner of the cleanup isn't named
- **Citation:** line 60: "until an explicitly approved cleanup".
- **Problem:** It doesn't say who approves it, where it is tracked, or who exports the rows.

### C13. 🟢 Nit: Option B is rejected only by implication
- **Citation:** "## Decision" and Option B.

**Not checked:** this reviewer read only the ADR. It did not open `sap-only-persistence-migration.md`, `AGENTS.md`, `mta.yaml` or `db/schema.cds`.

**Risk:** a reader who stops at the "Accepted" Decision will believe the app has no database. Stage 5 confirmed that the real database holds much more than the addenda describe.
