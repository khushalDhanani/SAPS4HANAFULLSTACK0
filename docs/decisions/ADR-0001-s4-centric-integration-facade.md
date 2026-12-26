# ADR-0001: Pure S/4HANA Integration Façade Architecture

## Status
**Accepted** (2026-09-05). **Superseded in part** by [ADR-0002](ADR-0002-application-data-classes.md) (2026-12-11) on application data storage: "zero local database persistence" and the cost and topology arguments below are historical. The decision that S/4HANA is the system of record for business documents still stands.

## Context
The SAP S/4HANA Full-Stack Purchase Order application provides a modern Fiori interface backed by SAP Cloud Application Programming Model (CAP) for viewing and creating Purchase Orders in SAP S/4HANA.

During architectural review of the persistence layer (`db/schema.cds`), it was noted that the schema file was empty. Two distinct architectural choices were evaluated:

1. **Option A — Pure S/4HANA Integration Façade**:
   The CAP application functions as an intelligent integration and orchestration layer. All business persistence, transactional state, master data, pricing routines, and validation rules remain solely within the SAP S/4HANA system of record.
2. **Option B — Full CAP Domain Application**:
   The CAP application provisions a local database to persist local shadow entities, draft models, audit logs, or approval workflows before publishing them to S/4HANA.

## Decision
We adopt **Option A — Pure S/4HANA Integration Façade**.

The application will maintain zero local database persistence. S/4HANA Gateway services (`C_PURCHASEORDER_FS_SRV` and `MM_PUR_PO_MAINT_V2_SRV`) act as the single source of truth for:
- Purchase Order headers, items, and schedule lines.
- Master data Value Helps (Suppliers, Company Codes, Purchasing Orgs/Groups, Plants, Storage Locations, Tax Codes, Currencies, Units of Measure).
- Draft creation, server-side validation, and document activation.

## Consequences
### Positive:
- **Single Source of Truth**: Eliminates data duplication, dual-write anomalies, and synchronization overhead between the app and S/4HANA.
- **Resource & Cost Optimization**: Eliminates the need to provision, license, and maintain a separate application database.
- **Real-Time Accuracy**: Eliminates stale data issues by executing live read and write operations against the S/4HANA Gateway.

### Negative / Trade-offs:
- **Backend Availability Dependency**: Read and write capabilities depend directly on S/4HANA Gateway availability and network connectivity.
- **No Local Offline Caching**: Requests are executed directly; caching or local queuing must be handled via specific middleware services if needed in future phases.

## Later history
The addenda about the HANA HDI container (2026-09-14, 2026-11-05, 2026-11-21) were removed on 2026-12-26 together with the BTP setup; they are in
Git history. Still true from them: the Goods Receipt feature (movement 101) was removed on 2026-11-21, and no physical table was dropped. A
table left by an earlier deployment stays until the repository owner approves its removal.
