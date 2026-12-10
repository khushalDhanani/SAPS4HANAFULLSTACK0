# Stage 6: Comprehension Test

Target: `docs/architecture/ARCHITECTURE.md`
FeatureRange: lines 1..90. DetailedRange: N/A (the document has no implementation plan section).
Date: 2026-12-10
Reviewer: `egm-comprehension`, run directly in a fresh context, with no document standard and no context files. It read only the target.

## What this proposes

This document describes an architecture that already exists. It does not propose a change. The application is a web front end in SAP's Fiori/UI5 style. Users use it to look up and create Purchase Orders in an SAP S/4HANA backend. A middle service built with SAP CAP runs on SAP BTP Cloud Foundry and sits between the UI and S/4.

The stated principle (from ADR-0001, "Option A") is that the application is only a façade: S/4 owns all business logic, validation and persistence. The document also lists the deployment units (MTA modules), the BTP services they bind to, and a few security rules: no hardcoded secrets, CSRF and session handling, and one role per application function.

## How the existing system works, per this document

A browser calls an Approuter. The Approuter sends `/odata/v4/*` and `/auth/*` to the CAP Node.js service and everything else to the HTML5 Application Repository, which serves the UI5 bundle.

The CAP service exposes an OData V4 API. Through a dedicated adapter folder (`srv/integration/s4hana/`), it calls two S/4 OData V2 services:
- `C_PURCHASEORDER_FS_SRV` handles reads and value helps.
- `MM_PUR_PO_MAINT_V2_SRV` handles creating a draft and then activating it.

Those calls go through the BTP Destination and Connectivity services, and optionally through Cloud Connector. The CAP service keeps CSRF tokens and S/4 session cookies across the draft-create and draft-activate calls, and turns S/4 errors into its own error format.

There is one piece of app-owned storage: an HDI container on HANA Cloud with "administrator monitoring" tables (user lock and password expiry). Authorization uses XSUAA with eight named roles.

## Findings

Every section could be paraphrased, so there are no Blockers.

### C1. 🟡 Major: the "pure façade" claim conflicts with the app's own database
- **Citation:** §1: "All business domain logic, master data, validation, and persistence are owned by the SAP S/4HANA backend". Compare §3 Persistence, and §4 Module 5 and Resource 5.
- **Problem:** §1 says S/4 owns all stored data, but §3 and §4 add an HDI container that the application owns. A reader cannot tell whether "Option A" allows this.

### C2. 🟡 Major: the stated scope doesn't match the roles and history mentioned
- **Citation:** §1: "querying and creating Purchase Orders". §3: "The Goods Receipt posting-attempt table was removed...". §5: the role list.
- **Problem:** The roles imply finance, sales and warehouse features, and Goods Receipt is mentioned but never introduced. A reader cannot tell which business objects the system handles.

### C3. 🟡 Major: the authorization model is missing
- **Citation:** §5 "Tenant Isolation"; §3 Routing row, "authentication gateway".
- **Problem:** The document names eight roles but says nothing about:
  - what each role may do;
  - where the checks run: Approuter, CAP annotations, CAP handlers, or S/4;
  - whether data is filtered by row or organisational unit.

### C4. 🟡 Major: the identity used to call S/4 is not stated
- **Citation:** §2 "Destination / Connectivity Service"; §5 "credentials … externalized via BTP Destination service".
- **Problem:** The document doesn't say whether S/4 sees the actual end user or a shared technical user. That decides whether S/4's own authorizations apply, and what the audit trail shows.

### C5. 🟡 Major: no rule for choosing Cloud Connector or direct HTTPS
- **Citation:** §2 diagram, line 42; §4 Resource 3.
- **Problem:** It doesn't say when each path applies (on-premise or cloud S/4? development or production?), or how the system is configured to pick one.

### C6. 🟡 Major: the "Tenant Isolation" bullet is not about tenant isolation
- **Citation:** §5 "Tenant Isolation: Dedicated tenant mode … one scope, role template and role collection per application role".
- **Problem:** The bullet describes how roles are laid out, and "Dedicated tenant mode" is not explained.

### C7. 🟡 Major: "administrator monitoring state" is not defined
- **Citation:** §3 Persistence row; §4 Module 5 and Resource 5.
- **Problem:** The document doesn't say:
  - whose users are monitored (S/4 or BTP);
  - where the lock and password-expiry data comes from;
  - who writes it, and which feature reads it.

### C8. 🟢 Nit: the Approuter is described as both stateless and managing sessions
- **Citation:** §2 "Session Management & Security"; §3 "Stateless proxy".

### C9. 🟢 Nit: CAP's tasks are listed but not explained
- **Citation:** §2 "Value Help Deduplication", "Draft Lifecycle Mgmt" and "Error Parsing"; §3 "payload normalization" and "error translation".

### C10. 🟢 Nit: "line scheduling" is not defined
- **Citation:** §3 S/4 Integration row: "draft creation, line scheduling, and document activation".

### C11. 🟢 Nit: the document never says why session cookies must carry over between draft calls
- **Citation:** §5: "Session & CSRF Protection … (Draft Create → Draft Activate)".

### C12. 🟢 Nit: "Option A" points to alternatives the reader can't see
- **Citation:** §1: "the application follows **Option A**".
- **Problem:** A one-line summary of the rejected options would help.

### C13. 🟢 Nit: the build output paths are not explained
- **Citation:** §4: `gen/srv`, `gen`, `gen/db`.
- **Problem:** The document never says that a build step (presumably `cds build`) creates these folders.

### C14. 🟢 Nit: no instructions for local development or HANA setup
- **Citation:** §5, `.env.local`; §4 Resource 5, "Requires a SAP HANA Cloud instance mapped to the space".

### C15. 🟢 Nit: a dated change note sits inside the component table
- **Citation:** §3: "removed from the model on 2026-11-21".
- **Problem:** The document also has no status or last-updated date of its own.

**Not checked:** this reviewer did not open ADR-0001, `mta.yaml` or `xs-security.json`, as instructed. C1, C2 and C12 may be partly answered there, but this document does not answer them itself.
