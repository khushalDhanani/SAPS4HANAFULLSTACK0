# SAP integration target architecture

> **Proposed / snapshot of 2026-12-11, not the running system.** Current: [ARCHITECTURE.md](../ARCHITECTURE.md) and the accepted ADRs in [docs/decisions](../../decisions/). Accepted from this set: ADR-0005 and ADR-0008.

- **Baseline:** `e93f328a`.
- **Status:** Proposed.
- **Target system:** S/4HANA 2024 Private Cloud, embedded Gateway, client 220.
- **SAP facts in this document:**
  - API names that appear in the repository are cited.
  - Anything about the live system that the repository does not prove is marked **Not verified**.
  - The repository's `docs/sap-metadata-reference/creatable-services.xlsx` and the `sap-s4hana-api-discovery` skill remain the source for service capability.
  - AGENTS.md's discovery protocol applies to every change below.

## 1. Current position (summary)

| Strong (keep) | Weak (change) |
|---|---|
| One credential policy (`SapRequestContext.js:57-118`) | Technical user on user requests (G-03) |
| Fail-closed CSRF; no write retry (`S4HttpClient.js`) | Raw `executeHttpRequest` writes without timeout (G-04, G-05) |
| `SAP_WRITE_NOT_CONFIRMED` for unanswered writes (`S4HttpErrors.js:49-59`) | Five divergent commit/uncertain implementations (G-07) |
| LUW sessions (`RfcClient.session`) | Same 30 s timeout for a call and a whole LUW (G-22) |
| A registry of services and entitlements (`sapServiceRegistry.js`) | The registry is not enforced and has drifted (G-08) |
| | No contract versioning; no channel policy (G-16) |

## 2. Integration channel policy (ADR-0004)

Use the first channel that supports the operation, as verified per AGENTS.md (metadata, plus a live proof for writes):

| Rank | Channel | Use for | Conditions |
|---|---|---|---|
| 1 | **SAP released OData API** (`API_*`, C1-released) | Reads and writes | Preferred. Stable contract across upgrades. |
| 2 | **SAP Fiori / Gateway UI or transactional service** (`*_SRV`, `C_*_FS_SRV`, `LORD_*`, `MM_PUR_PO_MAINT_V2_SRV`) | Only where no released API covers the step | Entry in the exception register with a reason. UI services are not upgrade-stable. |
| 3 | **Released BAPI over RFC** | Multi-step LUWs with no released OData, PM/HU/DMS BAPIs | Always inside one RFC session with explicit `BAPI_TRANSACTION_COMMIT` (WAIT) and rollback. Goes through the executor. |
| 4 | **Custom ABAP API** (Z function module or custom RAP service) | Gaps SAP does not cover (e.g. `Z_MM_*_LABEL_PDF`) | Owned in `docs/abap/`, versioned, in the exception register. Transport status Not verified. |
| 5 | **`RFC_READ_TABLE`** | **Read-only.** Value helps over customizing or text tables; authorization tables for the sync. | Never for writes. Never on business documents when an API exists (Stage 4 R3-3). Never with system credentials on a user request, except customizing texts in the allowlist. |
| ✗ | Direct DB access, screen scraping, SOAP without a reason | — | Not allowed |

**Exception register.** A table in `docs/sap-metadata-reference/` (existing folder). Each entry records:
- service or function
- channel rank
- reason
- released alternative
- review date
- owner

The current exceptions seeded from the code are listed in §8.

## 3. Identity per call (ADR-0006)

| Call origin | Target identity | Current |
|---|---|---|
| User request (read or write) | **The end user's SAP user**, through principal propagation:<br/>- OData: OAuth 2.0 SAML-bearer or X.509 client certificate issued for the user.<br/>- RFC: SNC with X.509.<br/>All of this is **Not verified** on client 220 and needs SAP Basis configuration. | Self-hosted: password replay. BTP RFC: technical user. |
| Background job (SAP user sync, lock and password monitors, health) | A **dedicated technical user per job**, minimum role (replaces the `SAP_ALL` connection user, f24 audit) | One connection user with `SAP_ALL` |
| Customizing text cache (TJ02T/TJ30T, order types) | Technical "reference-data" user, read-only role, results cached and **not personal** | `allowSystemCredentials` from user requests |

`allowSystemCredentials` becomes a declared property of an adapter method in the registry. A unit test fails if a method reached from a user-facing CAP action uses it and is not listed in the reference-data allowlist.

## 4. Principal propagation options (self-hosted, no BTP Cloud Connector)

| Option | OData | RFC | Prerequisites | Assessment |
|---|---|---|---|---|
| **A. X.509 per user (short-lived certificate)** | Client certificate, mapped to the SAP user (CERTRULE / table USREXTID) | SNC with X.509; SAP CommonCryptoLib in the container | An internal CA; a CAP-side certificate issuer keyed by the IdP subject; SAP trust and mapping configuration | **Recommended.** One mechanism for both channels. It mirrors what Cloud Connector does. Feasibility on the PCE tenant is **Not verified**. |
| B. OAuth 2.0 SAML-bearer to the S/4 OAuth server | Bearer token per user | Not covered (RFC still needs SNC) | S/4 OAuth client, SAML trust to the IdP | Partial: OData only. |
| C. SAP Logon/Assertion tickets | MYSAPSSO2 | Ticket over RFC | Ticket-issuing system trust | Legacy. Not recommended. |
| D. Keep password replay (interim) | Basic | User/password | none | Interim only (G-02). Harden per [RBAC §2.3](ENTERPRISE_RBAC_TARGET_ARCHITECTURE.md). |

The choice is recorded as **BLOCKED on SAP Basis feasibility**. Until it is resolved, the interim (D, hardened) stays in place.

## 5. Integration core components

```mermaid
flowchart LR
  A[Module adapter<br/>e.g. MaintenanceOrderAdapter] -->|getClients| F[S4ClientFactory<br/>one RfcClient + one S4HttpClient per process]
  F --> R[RfcClient<br/>pool · global limiter · call/LUW timeouts]
  F --> H[S4HttpClient<br/>get/post/patch · CSRF · timeout · X-CorrelationID]
  A --> REG[(sapServiceRegistry<br/>declared contract)]
  T[[contract test]] -. asserts declared == called .-> A
  R & H --> CTX[SapRequestContext<br/>identity policy]
```

- **`S4ClientFactory` (new, in `srv/integration/s4hana/`):**
  - Returns shared instances, so the concurrency limit and pools apply to the whole application.
  - Adapters receive clients by injection, as `RfcClient` / `S4HttpClient` tests already do.
- **`S4HttpClient`:**
  - Add `patch` / `delete` only when a verified write needs them.
  - All writes use the client's own methods, never `client._execute` (G-04, G-05).
- **`RfcClient`:**
  - Separate `S4_RFC_CALL_TIMEOUT_MS` from `S4_RFC_LUW_TIMEOUT_MS` (G-22).
- **Registry (`sapServiceRegistry.js`):**
  - Extend each entry with `channel`, `rank`, `contractVersion`, `methods[]` and `systemCredentials:boolean`.
  - It stays the single list the capability matrix uses.

## 6. Common SAP transaction pattern (ADR-0008)

```mermaid
sequenceDiagram
  participant UI
  participant CAP as CAP action
  participant EX as SapTransactionExecutor
  participant TA as TransactionAttempt (DB)
  participant AD as Adapter
  participant S4 as S/4HANA
  UI->>CAP: POST action + Idempotency-Key + X-Correlation-ID
  CAP->>CAP: authorize (DB rights + scope) · validate
  CAP->>EX: execute(flow, key, payload)
  EX->>TA: claim(key, flow, user, payloadHash) [unique]
  alt key exists
    TA-->>EX: previous outcome
    EX-->>UI: same result (or 409 if payload differs / in progress)
  end
  EX->>AD: write(payload, {timeout, correlationId})
  AD->>S4: BAPI+COMMIT WAIT / OData POST
  alt SAP returned success + document no.
    EX->>AD: readBack(docNo)
    AD->>S4: GET / GETDETAIL
    EX->>TA: CONFIRMED(docNo)
  else SAP returned error
    EX->>TA: REJECTED(messages)
  else timeout / no answer after send / read-back failed
    EX->>TA: UNCERTAIN(candidateDocNo?)
  end
  EX->>EX: audit(event, correlationId)
  EX-->>UI: outcome
  Note over EX,TA: Reconciler job: UNCERTAIN → SAP read by key/doc no → CONFIRMED or NOT_FOUND. Never auto-repost.
```

**Rules**
1. **Idempotency key is required** on every SAP write action. It is generated by the UI per form submission, which extends the existing PM `requestKey`. Without a key the server returns 400.
2. **The attempt is claimed before any SAP call.** The unique key, the user and the payload hash are stored. Same key with a different payload returns 409.
3. **Outcomes:** `CONFIRMED`, `REJECTED`, `UNCERTAIN`, `RECONCILED_FOUND`, `RECONCILED_NOT_FOUND`.
4. **Timeouts:**
   - A timeout before the request was sent is a retryable 503.
   - A timeout or lost answer after it was sent is `UNCERTAIN`, never retried automatically. This is today's `unansweredWrite` semantics, extended to RFC COMMIT.
5. **Read-back is mandatory** for `CONFIRMED` (AGENTS.md Definition of Done). If read-back fails, the outcome is `UNCERTAIN`.
6. **Reconciliation:**
   - A scheduled job (single leader through the existing lease pattern) resolves `UNCERTAIN` attempts by SAP read.
   - Lookup is by document number, or by a business key where SAP supports it: e.g. PO `SupplierQuotation` or external reference fields. Which fields can carry the key is **Not verified** per object.
   - Users see the attempt status. "Try again" reuses the same key.
7. **Reversal and recovery** are explicit business actions (cancel billing, TECO reversal, HU delete). They go through the same executor and are never automatic compensation.
8. **Status codes:** one mapping for the whole application:
   - `CONFIRMED`: 201 or 200.
   - `REJECTED`: the SAP 4xx/5xx mapped by `S4ErrorMapper`.
   - `UNCERTAIN`: 504 `SAP_WRITE_NOT_CONFIRMED` with the attempt ID.
9. **Audit:** every attempt transition writes the audit row in the same database transaction.

**Reference implementation.** `HandlingUnitBapiWriter.js` (BAPI → COMMIT → VEKP read) and `srv/pm/maintenance-notification/service.js` (request key, reconcile) together already contain each element. The executor extracts them; it does not invent new behaviour.

## 7. Contract versioning

- Each registry entry carries `contractVersion`:
  - for OData, the service version (e.g. `API_MAINTENANCEORDER;v=2`);
  - for RFC, the function name plus the parameter set used.
- The `$metadata` snapshots already in `docs/*-metadata/` become the stored contract. A read-only, opt-in tool (`ALLOW_LIVE_SAP_TOOLS=1`, same gate as `tools/find-creatable.py`) compares live metadata with the snapshot after each SAP upgrade.
- An adapter mapping change that needs a new contract version gets a registry change in the same commit.

## 8. Exception register seed (from code at `e93f328a`)

| Function / service | Current channel | Released alternative to evaluate | Note |
|---|---|---|---|
| PO create `MM_PUR_PO_MAINT_V2_SRV` | Rank 2 | `API_PURCHASEORDER_2` (**Not verified** on client 220) | Stage 4 R3-2 |
| Sales order `LORD_ODATA_ORDER_SRV` | Rank 2 | `API_SALES_ORDER_SRV` (**Not verified**) | R3-2 |
| Customer return (OData or RFC by env var) | Rank 2 / 3 | `API_CUSTOMER_RETURN_SRV` (**Not verified**) | R1-1; one route only |
| Inquiry `BAPI_INQUIRY_CREATEFROMDATA2` | Rank 3 | `API_SALES_INQUIRY_SRV` (**Not verified**) | R1-3 |
| Delivery `LE_SHP_QC_DLV*` | Rank 2 | `API_OUTBOUND_DELIVERY_SRV` (**Not verified**) | — |
| PM order `BAPI_ALM_ORDER_MAINTAIN` | Rank 3 | `API_MAINTENANCEORDER;v=2` already used for reads; write support **Not verified** | — |
| Labels `Z_MM_QUAR_LABEL_PDF`, `Z_MM_MIB_LABEL_PDF` | Rank 4 | none | Custom by design |
| `RFC_READ_TABLE` on VBAK/VBAP/LIPS/KNVV/MATDOC/MSEG/LTAK/LTAP/VEKP/VEPO | Rank 5 | Business APIs per table | R3-3 |
| `RFC_READ_TABLE` MAKT/T001L/CSKT from user searches with system credentials | Rank 5 | `API_PRODUCT_SRV`, `API_COSTCENTER_SRV`, value-help CDS (**Not verified**) | G-03 |

## 9. Migration complexity and risk

| Change | Complexity | Risk | Mitigation |
|---|---|---|---|
| Executor + `TransactionAttempt` | L | M | One flow at a time behind existing actions; dry-run E2E; live proof per flow needs your written go |
| Client factory | M | L | Pure refactor with existing unit tests |
| Channel migrations | L | M | Per flow; READ paths untouched until the replacement is proven |
| Principal propagation | L | H | **BLOCKED** on Basis; interim hardening first |
