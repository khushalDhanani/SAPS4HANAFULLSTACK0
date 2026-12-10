# SAP S/4HANA 2024 standard baseline (Stage 2)

Status: **baseline only. No gap analysis.** Prepared 2026-12-10 13:11 IST. The Stage 1 discovery was used only for business context (which modules this project touches). Nothing in this repository was used as a definition of SAP standard.

## 0. How to read this document

### Evidence labels

| Label | Meaning |
| --- | --- |
| **V** | Verified this session against an official SAP source (SAP Help Portal, SAP Business Accelerator Hub page, CAP documentation). The source is listed in section 9. |
| **V-s** | Found in an official SAP source through a web search summary. The name and purpose were confirmed; release, version and field details were not read in full. |
| **K** | Long-established SAP standard, stated from domain knowledge. **Not verified this session.** Confirm in the target system (SE80/SU21/STC01/`$metadata`) or on SAP Help before relying on it. |
| **NV** | Not verified; a doubt or conflict exists. Listed in section 10. |

No API, transaction, CDS view or authorization object in this document was invented. Anything not seen in an official source is labelled **K** or **NV**.

### Classification labels

| Code | Meaning |
| --- | --- |
| **M** | Mandatory SAP standard: the standard process or control cannot work, or SAP's own rules are broken, without it. |
| **R** | SAP recommended (best practice, released-API usage, clean core). |
| **O** | Optional SAP functionality (switchable or scenario-dependent). |
| **I** | Industry-specific. |
| **C** | Custom business requirement (no SAP standard defines it). |

### Target-release assumption

"SAP S/4HANA 2024" means the 2024 on-premise / Private Cloud release line (FPS00 and later). The connected test system was described in Stage 1 records as "S/4HANA 2024 Private Cloud". That is a **project record [doc], not re-verified** in this stage. Public Cloud differences are called out where they matter.

---

## 1. Independent SAP standard architecture

### 1.1 Deployment options and what changes

| Topic | On-premise | Private Cloud (RISE, Private Edition) | Public Cloud | Ref |
| --- | --- | --- | --- | --- |
| Release cadence | Yearly release plus FPS (2024 → FPS01, FPS02…) | Same codeline as on-premise | Twice-yearly (YYMM, e.g. 2408, 2502) | K |
| Who runs the system | Customer | SAP runs infrastructure and Basis; the customer keeps full functional and ABAP scope | SAP, multi-tenant | K |
| Classic ABAP (SE80, modifications, unreleased objects) | Allowed | Allowed, but against SAP clean-core guidance | **Not allowed**; ABAP Cloud only | V-s [S12] |
| Extensibility model | Clean-core levels A–D (successor of the 3-tier model); level A = ABAP Cloud plus released APIs | Same as on-premise | ABAP Cloud (on-stack) and side-by-side only | V-s [S12][S13] |
| Integration contract | Released APIs preferred; classic BAPI/RFC/IDoc still technically possible | Same; classic interfaces are "level B" (classic APIs) | Released APIs only, via communication arrangements (`SAP_COM_xxxx`) | V-s [S12] |
| Authorization | PFCG roles, authorization objects (SU21), `S_SERVICE`/`S_START` for OData, `S_RFC` for RFC | Same as on-premise | Business roles, business catalogs, IAM apps (no PFCG for customers) | V-s [S9][S17] |
| Classic WM (LE-WM) | Compatibility-pack use right ending, reported as 31-12-2025 | Same | Not available | NV [S16] |

### 1.2 Reference architecture for a side-by-side CAP extension (what SAP recommends)

```text
Browser (SAP Fiori / SAPUI5, launchpad or standalone)
   │  OData V4 (preferred) / V2, CSRF-protected, user JWT
   ▼
Approuter (XSUAA login, CSRF, route → destination)                       R
   ▼
CAP service (Node.js/Java) — domain model, @requires/@restrict,           R
   input validation, orchestration, audit log via @cap-js/audit-logging
   │  remote service = imported $metadata of a RELEASED API (cds import)  R
   │  destination + principal propagation (user identity to S/4)          R
   ▼
SAP BTP Destination + Connectivity (Cloud Connector for Private/on-prem)  R
   ▼
S/4HANA: SAP Gateway / ABAP RESTful (RAP) — released A2X API              R
   (OData V2 *_SRV or OData V4 service group), SOAP for async/bulk        R
   classic BAPI/RFC only where no released API exists (clean-core level B) O
   ▼
SAP authorization check in S/4 (PFCG objects of the business user)        M
Business document number, status and document flow in S/4                 M
```

Core rules of this architecture:

| # | Rule | Class | Ref |
| --- | --- | --- | --- |
| A1 | S/4HANA stays the system of record for business documents; the extension must not create a second copy of the truth. | R | K |
| A2 | Use released (A2X) APIs from the SAP Business Accelerator Hub. UI (`C_*`, `*_FS_SRV`, `*_WL_SRV`, Fiori app) services are internal app services and are not a stable contract. | R | V-s [S12] |
| A3 | Import the API's EDMX with `cds import` and consume it as a CAP remote service bound to a destination. | R | V [C1] |
| A4 | Propagate the business user's identity to S/4 so that SAP's own authorization checks and change documents name the real user (principal propagation). | R | K |
| A5 | Every write is authorized twice: the CAP role check (coarse), then SAP's PFCG object check (authoritative). | M (SAP side) / R (CAP side) | K |
| A6 | Use CAP `@restrict` with `where` for instance-based (org-level) restriction when data is local. For remote data, push the restriction into the remote query or rely on the SAP-side check. | R | V [C3] |
| A7 | Audit personal-data access and changes with `@cap-js/audit-logging` and the SAP Audit Log Service on BTP. | R | V [C2] |
| A8 | Writes are not retried blindly; use idempotency keys or read-after-timeout before any retry. | R | K |
| A9 | Asynchronous or bulk postings (e.g. journal entries) use the SOAP/async APIs with AIF monitoring rather than synchronous loops. | R | V-s [S6] |

---

## 2. Module applicability

The applicability shown is to the **project's business context** (Stage 1), not a gap verdict.

| # | Module | SAP S/4HANA 2024 status | Applicable to this baseline? | Why |
| --- | --- | --- | --- | --- |
| 1 | Enterprise / cross-application (BP, product, org structure, output, workflow, security) | Core | **Yes** | Every module depends on it |
| 2 | PM / EAM | Core | **Yes** | Project has PM flows |
| 3 | MM (Purchasing, Inventory Management, Invoice Verification) | Core | **Yes** | Project has PO flows |
| 4 | FI (GL, AR, AP, Asset Accounting) | Core (Universal Journal) | **Yes, limited** | SD billing posts to FI; AR is the follow-on |
| 5 | CO (Overhead, Product Costing, Profitability Analysis) | Core (Universal Journal) | **Yes, limited** | Account assignment on PO / PM orders |
| 6 | SD (sales, shipping LE-SHP, billing) | Core | **Yes** | Project has SD and LE flows |
| 7 | PP | Core | **Reference only** | No project use found in Stage 1 |
| 8 | QM | Core | **Reference only** | Inspection lot is read for labels only |
| 9 | WM / EWM | LE-WM: compatibility scope (time-limited); **EWM (embedded or decentral) and Stock Room Management are the S/4 successors** | **Yes** | Project uses classic WM objects |
| 10 | PS | Core (classic PS plus Enterprise Projects) | **Reference only** | WBS used as account assignment only |
| 11 | HCM | **Not part of the S/4HANA core**: "SAP HCM for SAP S/4HANA" (H4S4) is a separate on-premise product; SuccessFactors is the cloud strategy | **Out of scope** | No project use; different product (V-s [S11]) |

---

## 3. Module-wise standard functionality catalogue

Each module uses the same headings. Where a heading is not material for a module it says so. Labels per row: classification / evidence.

### 3.1 Enterprise and cross-application

| Aspect | Standard content | Class / Ref |
| --- | --- | --- |
| Purpose | Shared master data, organizational structure, output, workflow, security and integration used by all modules | M / K |
| Submodules | Business Partner (BP: customer and supplier roles, CVI), Product master, Organizational structure (client, company code, plant, storage location, sales area, purchasing org, shipping point, warehouse), Output management, Flexible Workflow, Change documents, Application Log, Number ranges | M / K |
| Master data | Business Partner (`API_BUSINESS_PARTNER`, V-s [S8]); Product (`API_PRODUCT_SRV`, V2; SAP recommends Product V2 on OData V4, V-s [S8]) | M / V-s |
| Business rules | Customer/supplier exist only as BP roles (CVI) in S/4HANA; the classic customer and vendor master transactions redirect to BP | M / K |
| Org dependencies | Every transaction is client-dependent and bound to org units; authorizations are checked per org unit | M / K |
| Workflow | Flexible Workflow (scenario-based, configurable conditions) for PR, PO, supplier invoice and others; SAP Business Workflow as the classic engine | O / K |
| Change history | Change documents (CDHDR/CDPOS) are written by the standard posting logic; an extension writing through released APIs inherits them | M / K |
| Logging | Application Log (SLG1), Security Audit Log (SM20/RSAU_READ_LOG), system log (SM21) | M (Security Audit Log configured per security policy) / K |
| Output | Output management (BRF+-based determination in S/4) for PO, billing, delivery documents | O / K |
| Authorizations | `S_TCODE`, `S_START` (OData V4 / app start), `S_SERVICE` (OData V2 / Gateway service), `S_RFC` (RFC function group), `S_USER_GRP` (user maintenance) | M / V-s [S9], K for `S_USER_GRP` |
| User lifecycle | SU01 / `BAPI_USER_LOCK`, `BAPI_USER_UNLOCK` (classic, not released for ABAP Cloud) | O / K |
| Exception handling | BAPIRET2 messages (type S/I/W/E/A); OData `error` payload with SAP message class and number | M / K |

### 3.2 Plant Maintenance / Enterprise Asset Management

| Aspect | Standard content | Class / Ref |
| --- | --- | --- |
| Purpose | Keep technical assets available: inspect, maintain, repair, record history and cost | M / K |
| Submodules | Technical objects (functional location, equipment), maintenance notifications, maintenance orders, preventive maintenance (task lists, maintenance plans), work clearance, confirmations, history | M (core), O (work clearance, mobile) / K |
| Lifecycle | Notification (malfunction / request) → order (planning, operations, components, costs) → release → execution (goods issue, confirmations) → technical completion (TECO) → settlement (CO) → business completion | M / K |
| Master data | Functional location, equipment, BOM, task list, maintenance plan, work center, catalog codes (damage, cause, activity) | M / K |
| Transactional data | Notification (QMEL-based, type e.g. M1/M2/M3 in the standard sample configuration), maintenance order (AUFK/AFKO-based, order type e.g. PM01 in sample config) | M / K |
| Document relationships | Notification ↔ order; order → reservations / purchase requisitions → material documents; order → confirmations; order → settlement to cost center / WBS / asset | M / K |
| Status management | System status (e.g. CRTD, REL, TECO, CLSD for orders; OSNO, NOPR, NOCO for notifications) plus user status profiles | M (system) / O (user) / K |
| Validations / rules | Notification type determines catalog profile and partner scheme; order type determines number range, settlement profile and costing; release checks material availability optionally | M / K |
| Org dependencies | Maintenance plant, planning plant, work center, maintenance planner group, business area, company code via plant | M / K |
| Workflow | Optional approval of notifications/orders (classic SAP Business Workflow events; Flexible Workflow where offered) | O / K |
| Authorizations | `I_QMEL` (notification type), `I_IWERK` (maintenance planning plant), `I_SWERK` (maintenance plant), `I_AUART` (order type), `C_AFKO_AWK` (order plant, order type) | M / V-s [S10] |
| Released APIs | `API_MAINTNOTIFICATION` (OData V2; create/update/display, extended in 2025 FPS01); `API_MAINTENANCEORDER;v=2` (Maintenance Order V2, technical `API_MAINTENANCEORDER_0002`); predecessor Maintenance Order API marked deprecated in Cloud | R / V-s [S4] |
| Classic interfaces | `BAPI_ALM_NOTIF_CREATE`, `BAPI_ALM_NOTIF_SAVE`, `BAPI_ALM_ORDER_MAINTAIN` (classic BAPIs; not released for ABAP Cloud) | O / K |
| Reporting | IW29/IW39 lists (classic), Fiori apps for notifications and orders, Maintenance Order cubes (CDS analytics) | R / V-s [S10] for cube existence |
| Reversal / cancellation | Notification: complete or put in process; not deleted (deletion flag). Order: TECO can be revoked; confirmations are cancelled (reverses goods movements and costs); deletion flag, not physical deletion | M / K |
| Exceptions | Missing catalog / partner data → incomplete notification; locked object (enqueue) → retry later | M / K |

### 3.3 Materials Management

| Aspect | Standard content | Class / Ref |
| --- | --- | --- |
| Purpose | Procure materials and services, manage inventory, verify supplier invoices | M / K |
| Submodules | Purchasing (PR, RFQ, contract, scheduling agreement, PO), Inventory Management (goods movements, physical inventory), Logistics Invoice Verification (supplier invoice), Source of supply, Release strategy / Flexible Workflow | M (purchasing, IM, LIV) / O (RFQ, contracts, scheduling agreements) / K |
| Lifecycle (procure-to-pay) | PR → (source / approval) → PO → (release) → output to supplier → goods receipt (movement 101) → supplier invoice (3-way match) → payment (FI-AP) | M / K |
| Master data | Business Partner (supplier role), product, purchasing info record, source list, conditions, contracts | M / K |
| Transactional data | PR (EBAN), PO (EKKO/EKPO/EKET), material document (MATDOC in S/4), supplier invoice (RBKP/RSEG) | M / K |
| Document relationships | PR → PO → GR material document → invoice → FI accounting document; PO history (EKBE) | M / K |
| Status management | PO release status (release strategy), PO item completion/deletion flags, GR/IR status | M (deletion flag) / O (release strategy) / K |
| Validations / rules | Document type + item category + account assignment category determine required fields; tolerance groups for price/quantity in GR and invoice; account determination (OBYC) on goods movement | M / K |
| Org dependencies | Company code, purchasing organization, purchasing group, plant, storage location | M / K |
| Workflow | Release strategy (classic) or Flexible Workflow for PR / PO | O / K |
| Authorizations | `M_BEST_BSA` (PO document type), `M_BEST_EKO` (purchasing org), `M_BEST_EKG` (purchasing group), `M_BEST_WRK` (plant); goods movement: `M_MSEG_BWA`, `M_MSEG_WMB` (K) | M / V-s [S7] for `M_BEST_*`; K for `M_MSEG_*` |
| Released APIs | Purchase Order **OData V4** `API_PURCHASEORDER_2` (successor); `API_PURCHASEORDER_PROCESS_SRV` (OData V2) **deprecated** | R / V-s [S2] |
| | Material document `API_MATERIAL_DOCUMENT_SRV` (read, create; header-level `Cancel` and item-level `CancelItem`) | R / V-s [S14] |
| | Purchase Requisition OData V2 API listed on SAP Help (technical name not read in full) | R / NV |
| Reporting | PO lists, PO history, stock overview, Fiori "Monitor Purchase Order Items" and analytical apps | R / K |
| Reversal / cancellation | PO: deletion flag per item (not physical delete); GR: cancellation creates a reversal material document and flags the original as cancelled; invoice: reversal (MR8M) creates a reversal FI document | M / V-s [S14] for GR cancel, K otherwise |
| Exceptions | Tolerance exceeded → invoice blocked for payment; period closed → posting refused; missing account determination → GR refused | M / K |

### 3.4 Financial Accounting

| Aspect | Standard content | Class / Ref |
| --- | --- | --- |
| Purpose | Statutory and management accounting in the Universal Journal | M / K |
| Submodules | General Ledger, Accounts Receivable, Accounts Payable, Asset Accounting, Bank Accounting, Closing | M / K |
| Lifecycle (relevant part) | SD billing document → **transfer to accounting** (automatic, or manual release when blocked) → customer open item (AR) → incoming payment → clearing | M / K |
| Master data | GL account (chart of accounts / company code), BP customer/supplier financial data, house banks, asset master | M / K |
| Transactional data | Journal entry (BKPF header; ACDOCA Universal Journal line items) | M / K |
| Status / rules | Posting period must be open (posting period variant); document balanced; field status groups; duplicate-invoice check (AP) | M / K |
| Org dependencies | Company code, ledger, controlling area link, fiscal year variant | M / K |
| Authorizations | `F_BKPF_BUK` (company code), `F_BKPF_KOA` (account type); also `F_BKPF_BUP` posting-period authorization | M / V-s [S10b] |
| Released APIs | `JournalEntryBulkCreationRequest_In` (SOAP, asynchronous; result via `JournalEntryBulkCreationRequest_Out`); synchronous `JournalEntryCreateRequestConfirmation_In`; Journal Entry Change / Clearing (async); Operational Journal Entry Item – Read (OData) | R / V-s [S6] |
| Monitoring | AIF for SOAP service messages (stated for Cloud) | R / V-s [S6] |
| Reversal | Reverse a journal entry with a reversal document (FB08 classic, Fiori "Manage Journal Entries"); billing-originated FI documents are reversed by **cancelling the billing document in SD**, not in FI | M / K |
| Exceptions | Period closed, account blocked, missing tax code → posting refused with FI message | M / K |

### 3.5 Controlling

| Aspect | Standard content | Class / Ref |
| --- | --- | --- |
| Purpose | Internal cost and profitability management, integrated in the Universal Journal | M / K |
| Submodules | Cost center accounting, internal orders, product cost controlling, profitability analysis (margin analysis), profit center accounting | M (cost centers, profit centers) / O (internal orders, costing-based CO-PA) / K |
| Relevance here | Account assignment objects on PO items and PM orders (cost center, internal order, WBS element, asset) and order settlement | M / K |
| Master data | Cost center, profit center, internal order, cost element (now GL account of type "secondary/primary cost") | M / K |
| Rules | Account assignment category on a PO item makes the matching CO object mandatory; CO objects must be valid on the posting date and not locked | M / K |
| Authorizations | `K_CSKS` (cost center master), `K_ORDER` (internal orders) | M / **NV** (not found in search) |
| Released APIs | Cost center and profit center read APIs exist on the Business Accelerator Hub | R / **NV** (names not confirmed this session) |

### 3.6 Sales and Distribution (including LE shipping and billing)

| Aspect | Standard content | Class / Ref |
| --- | --- | --- |
| Purpose | Order-to-cash: pre-sales, sales, shipping, billing, returns | M / K |
| Submodules | Pre-sales (inquiry, quotation), sales order, contracts / scheduling agreements, availability check (ATP / aATP), credit management (FIN-FSCM-CR in S/4), shipping (LE-SHP outbound delivery, picking, packing, goods issue), billing, returns and credit/debit memos | M (order, delivery, billing) / O (inquiry, quotation, contracts, aATP) / K |
| Lifecycle | (Inquiry → quotation) → sales order → credit check → ATP → outbound delivery → picking/packing → post goods issue (movement 601) → billing → transfer to accounting → AR | M / K |
| Returns lifecycle | Customer return (order type e.g. RE in sample config) → returns delivery → goods receipt (movement 651) → credit memo (billing) | M / K |
| Master data | BP customer (sales area data), product sales data, pricing conditions (condition records), customer-material info, output records | M / K |
| Transactional data | Sales document (VBAK/VBAP/VBEP), delivery (LIKP/LIPS), billing document (VBRK/VBRP), document flow (VBFA) | M / K |
| Status management | Overall/processing status, delivery status, billing status, credit status, incompletion status (incompletion log) | M / K |
| Validations / rules | Sales document type controls numbering, item categories, schedule line categories; incompletion procedure must be satisfied before follow-on documents; copy control between documents; pricing procedure determination | M / K |
| Org dependencies | Sales area (sales org + distribution channel + division), sales office/group, plant, shipping point, billing via sales org | M / K |
| Workflow | Credit block release; Flexible Workflow for some documents; output management for document output | O / K |
| Authorizations | `V_VBAK_AAT` (sales document type), `V_VBAK_VKO` (sales area), `V_LIKP_VST` (shipping point), `V_VBRK_FKA` (billing type), `V_VBRK_VKO` (billing sales org) | M / V-s [S7b] |
| Released APIs | Sales Order `API_SALES_ORDER_SRV` (OData V2, A2X; create/update/delete since 1809) | R / V-s [S1] |
| | Outbound Delivery `API_OUTBOUND_DELIVERY_SRV` (create from sales order and others; goods issue and picking actions; some doc-flow entities deprecated) | R / V-s [S3] |
| | Billing Document `API_BILLING_DOCUMENT_SRV` (create from billable documents; read header, items, partners, pricing, texts) | R / V-s [S3] |
| | Customer Return `API_CUSTOMER_RETURN_SRV` (OData V2, create/read/update/delete) | R / V-s [S8] |
| | Sales inquiry released API | NV (not found) |
| Classic interfaces | `BAPI_SALESORDER_CREATEFROMDAT2`, `BAPI_CUSTOMERRETURN_CREATE`, `BAPI_INQUIRY_CREATEFROMDATA2` (classic, not ABAP-Cloud released) | O / K |
| Reporting | Sales order fulfillment monitor, delivery due list (VL10*), billing due list (VF04), document flow, sales analytics (CDS) | R / K |
| Reversal / cancellation | Sales order: reject items (reason for rejection) or delete if no follow-on; delivery: reverse goods issue (VL09) then delete delivery; billing: **cancel billing document** (VF11) which creates a cancellation document and reverses the FI posting | M / K |
| Exceptions | Credit block, incompletion, ATP shortfall, pricing error → document saved with block or refused per configuration | M / K |

### 3.7 Production Planning (reference only)

| Aspect | Standard content | Class / Ref |
| --- | --- | --- |
| Purpose | Plan and execute production | M / K |
| Lifecycle | MRP / MRP Live → planned order → production order → release → goods issue → confirmation → goods receipt (101) → TECO → settlement | M / K |
| Master data | BOM, routing / master recipe, work center, production version | M / K |
| Authorizations | `C_AFKO_AWK` (order type and plant) | M / V-s [S10] (named for PM order migration) |
| Released APIs | Production Order V2 `API_PRODUCTION_ORDER_2_SRV` (OData V2; create, read, update, set statuses; serial numbers in 2025) | R / V-s [S5] |
| Reversal | Cancel confirmation (reverses its goods movements) | M / V-s [S14] |

### 3.8 Quality Management (reference only)

| Aspect | Standard content | Class / Ref |
| --- | --- | --- |
| Purpose | Quality planning, inspection, notification, certificates | M / K |
| Lifecycle | Inspection lot (from GR, production, delivery, manual) → results recording → usage decision → stock posting (from quality to unrestricted / blocked) | M / K |
| Master data | Inspection plan, master inspection characteristic, inspection type setup in product master | M / K |
| Released APIs | Inspection Lot `API_INSPECTIONLOT_SRV` (`A_InspectionLot`; create limited to origin 89 "Miscellaneous") | R / V-s [S5] |
| Authorizations | `Q_QMEL` (quality notification) and inspection-lot objects | M / **NV** |

### 3.9 Warehouse Management / EWM

| Aspect | Standard content | Class / Ref |
| --- | --- | --- |
| Strategic position | **EWM** (embedded in S/4 or decentral) is the strategic warehouse solution; **Stock Room Management** (introduced 1909) is the simple successor for small, manual warehouses; **LE-WM** is compatibility scope only | M (strategy) / V-s [S16] for SRM scope, NV for the end date |
| Submodules (EWM) | Inbound, outbound, internal movements, physical inventory, handling units, packing, VAS, slotting, wave management, labour management, yard | M (core) / O (VAS, labour, yard) / K |
| Lifecycle (EWM outbound) | Outbound delivery (S/4) → EWM outbound delivery order → wave → warehouse task / warehouse order → picking confirmation → packing → goods issue (posted back to S/4) | M / K |
| Lifecycle (LE-WM classic) | Delivery / material document → transfer requirement → transfer order → confirmation | M (where still licensed) / K |
| Handling units | HU (cross-application object, VEKP/VEPO) with packaging material; packing instruction (PACKKP) | M / K |
| Master data | Warehouse number, storage types/bins, product warehouse data, packaging specifications | M / K |
| Org dependencies | Warehouse number assigned to plant / storage location | M / K |
| Authorizations | LE-WM: `L_LGNUM` (warehouse number / storage type) | M / **NV** |
| | EWM API: business catalog `SAP_SCM_BC_EWM_API` (stated for Cloud) | R / V-s [S15] |
| Released APIs | Warehouse Order and Task (A2X), OData V4: service group `api_warehouse_order_task_2`, service `warehouseorder`, version 0001 (create tasks, confirm product / HU tasks, assign, lock) | R / V-s [S15] |
| | Handling Unit `API_HANDLING_UNIT`, Packing Instruction `API_PACKINGINSTRUCTION` | R / **NV** (not found in search) |
| Classic interfaces | `BAPI_HU_CREATE`, `BAPI_HU_PACK`, `BAPI_HU_UNPACK`, `BAPI_HU_DELETE` (classic HU BAPIs) | O / K |
| Reversal | Goods movement cancellation through material document; HU deletion only when empty and without follow-on; warehouse task cancellation before confirmation | M / K |

### 3.10 Project System (reference only)

| Aspect | Standard content | Class / Ref |
| --- | --- | --- |
| Purpose | Plan, execute and control projects (costs, dates, resources) | M / K |
| Objects | Classic PS: project definition, WBS element, network, activity, milestone. Enterprise projects (Commercial Project Management / Enterprise Project): project definition and project elements | M / K |
| Released APIs | Enterprise Project `API_ENTERPRISE_PROJECT_SRV;v=0002` (create/read/update/delete project definition and elements); a search summary named `API_PROJECT_V3` for classic PS on-premise | R / V-s [S18] for Enterprise Project, **NV** for `API_PROJECT_V3` |
| Relevance | WBS element as account assignment object on PO/PM orders | M (when the account assignment category requires it) / K |

### 3.11 Human Capital Management

| Aspect | Standard content | Class / Ref |
| --- | --- | --- |
| Status | Not part of the S/4HANA core. "SAP HCM for SAP S/4HANA" is a separate on-premise product; SuccessFactors Employee Central is the cloud strategy; integration add-on ECS4HCM | V-s [S11] |
| Applicability | **Out of scope** for this baseline | — |

---

## 4. Standard business process lifecycle catalogue

| ID | Process | Standard document chain | Reversal path | Class |
| --- | --- | --- | --- | --- |
| P2P | Procure-to-pay | PR → PO → GR (101) → supplier invoice → payment | Item deletion flag; GR cancel; invoice reversal | M |
| O2C | Order-to-cash | (Inquiry → quotation) → sales order → delivery → PGI (601) → billing → FI → payment | Reject items; reverse PGI; cancel billing | M (inquiry/quotation O) |
| RET | Customer returns | Return order → returns delivery → GR (651) → credit memo | Cancel credit memo; reverse GR | M |
| PM-CM | Corrective maintenance | Notification → order → release → execution → TECO → settlement | Revoke TECO; cancel confirmations | M |
| PM-PV | Preventive maintenance | Maintenance plan → call → order | Skip / reset calls | O |
| WM-OUT | Warehouse outbound (EWM) | Delivery → warehouse tasks → pick → pack (HU) → GI | Cancel open tasks; reverse GI | M (where EWM is used) |
| FI-SD | Billing → accounting | Billing document → transfer to accounting (auto or release) | Cancel billing in SD | M |
| PP-MTS | Make-to-stock | Planned order → production order → GI → confirmation → GR → settlement | Cancel confirmation | M (where PP is used) |
| QM-INSP | Inspection | Inspection lot → results → usage decision → stock posting | Change usage decision (restricted) | M (where QM is active) |

---

## 5. SAP data model and business object catalogue

Tables are given as orientation only: an extension must use **APIs or released CDS views**, not tables. All table names are **K** (not verified this session).

| Business object | Key S/4 tables (K) | Released access path | Key org fields |
| --- | --- | --- | --- |
| Business Partner | BUT000, KNA1/LFA1 via CVI | `API_BUSINESS_PARTNER` (V-s) | — |
| Product | MARA, MARC, MARD | `API_PRODUCT_SRV` / Product V2 (V-s) | Plant |
| Purchase order | EKKO, EKPO, EKET, EKBE | `API_PURCHASEORDER_2` (V-s) | Company code, purchasing org, plant |
| Material document | MATDOC (S/4 single table) | `API_MATERIAL_DOCUMENT_SRV` (V-s) | Plant, storage location |
| Sales order | VBAK, VBAP, VBEP, VBFA | `API_SALES_ORDER_SRV` (V-s) | Sales area |
| Outbound delivery | LIKP, LIPS | `API_OUTBOUND_DELIVERY_SRV` (V-s) | Shipping point |
| Billing document | VBRK, VBRP | `API_BILLING_DOCUMENT_SRV` (V-s) | Sales org |
| Customer return | VBAK/VBAP (return order type) | `API_CUSTOMER_RETURN_SRV` (V-s) | Sales area |
| Journal entry | BKPF, ACDOCA | Journal Entry SOAP APIs (V-s) | Company code |
| Maintenance notification | QMEL, QMIH | `API_MAINTNOTIFICATION` (V-s) | Maintenance plant |
| Maintenance order | AUFK, AFKO, AFVC | `API_MAINTENANCEORDER;v=2` (V-s) | Planning plant |
| Production order | AUFK, AFKO, AFPO | `API_PRODUCTION_ORDER_2_SRV` (V-s) | Plant |
| Inspection lot | QALS | `API_INSPECTIONLOT_SRV` (V-s) | Plant |
| Handling unit | VEKP, VEPO | `API_HANDLING_UNIT` (NV) | Plant / warehouse |
| EWM warehouse order / task | /SCWM/ tables | `api_warehouse_order_task_2` (V-s) | EWM warehouse |
| Enterprise project | — | `API_ENTERPRISE_PROJECT_SRV;v=0002` (V-s) | Company code / profit center |

Cross-object rules (all **M / K**): every follow-on document records its predecessor in the document flow; SAP owns number assignment (internal number ranges); status is set only by the business logic (system status), never written directly; cancellations create new documents rather than deleting old ones.

---

## 6. Verified SAP API catalogue

"Released" means listed as an A2X/released API on SAP Help / Business Accelerator Hub. Deployment: OP = on-premise, PCE = Private Cloud Edition, Pub = Public Cloud.

| Technical name | Purpose | Protocol | Release seen | Deployment | Status | Doc ref | Verification method |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `API_SALES_ORDER_SRV` | Sales order CRUD | OData V2 | CUD since 1809; extended 2025 FPS01 | OP, PCE, Pub | Released (A2X) | [S1] | `/IWFND/MAINT_SERVICE` + `$metadata`; Business Accelerator Hub `OP_API_SALES_ORDER_SRV_0001` |
| `API_PURCHASEORDER_2` | Purchase order (successor) | OData V4 | OData V4 PO API documented on-prem 2023 | OP, PCE, Pub | Released | [S2] | `/IWFND/V4_ADMIN` service group + `$metadata` |
| `API_PURCHASEORDER_PROCESS_SRV` | Purchase order | OData V2 | — | OP, PCE, Pub | **Deprecated** (successor `API_PURCHASEORDER_2`) | [S2] | Business Accelerator Hub state |
| `API_OUTBOUND_DELIVERY_SRV` | Outbound delivery create/change, PGI, picking | OData V2 | — | OP, PCE, Pub (`SAP_COM_0106` in Cloud) | Released; some entities deprecated | [S3] | `$metadata` + function imports |
| `API_BILLING_DOCUMENT_SRV` | Billing document create from billable docs, read | OData V2 | — | OP, PCE, Pub | Released | [S3] | `$metadata` |
| `API_CUSTOMER_RETURN_SRV` | Customer return CRUD | OData V2 | 2025 FPS01 doc | OP, PCE, Pub | Released | [S8] | `$metadata` |
| `API_MAINTNOTIFICATION` | Maintenance notification create/update/display | OData V2 | Extended 2025 FPS01 | OP, PCE, Pub | Released | [S4] | `$metadata`; CSRF fetch then POST |
| `API_MAINTENANCEORDER;v=2` (`API_MAINTENANCEORDER_0002`) | Maintenance order V2 | OData V2 | 2025 FPS01 doc | OP, PCE, Pub | Released; V1 deprecated in Cloud | [S4] | `$metadata` |
| `API_MATERIAL_DOCUMENT_SRV` | Goods movements read/create/cancel | OData V2 | — | OP, PCE, Pub | Released | [S14] | `$metadata` + `Cancel`/`CancelItem` |
| `API_PRODUCTION_ORDER_2_SRV` | Production order V2 | OData V2 | Extended 2025 | OP, PCE, Pub | Released | [S5] | `$metadata` |
| `API_INSPECTIONLOT_SRV` | Inspection lot (create only origin 89) | OData V2 | 2023 create extension | OP, PCE, Pub (`SAP_COM_0318`) | Released | [S5] | `$metadata` |
| `JournalEntryBulkCreationRequest_In` | Post journal entries (async) | SOAP | — | OP, PCE, Pub | Released | [S6] | SOAMANAGER endpoint; AIF monitor |
| `JournalEntryCreateRequestConfirmation_In` | Post journal entry (sync) | SOAP | — | OP, PCE, Pub | Released | [S6] | SOAMANAGER |
| `API_BUSINESS_PARTNER` | BP / customer / supplier CRUD | OData V2 | — | OP, PCE, Pub | Released | [S8] | `$metadata` |
| `API_PRODUCT_SRV` | Product master | OData V2 | — | OP, PCE, Pub | Released; Product V2 (OData V4) recommended for most entities | [S8] | `$metadata` |
| `api_warehouse_order_task_2` / `warehouseorder` 0001 | EWM warehouse orders and tasks | OData V4 | — | OP, PCE, Pub | Released | [S15] | `/IWFND/V4_ADMIN` |
| `API_ENTERPRISE_PROJECT_SRV;v=0002` | Enterprise projects | OData V2 | 2308 doc (Cloud) | Pub confirmed; OP/PCE **NV** | Released | [S18] | `$metadata` |

Classic RFC-enabled function modules (`BAPI_*`, `RFC_READ_TABLE`, `BAPI_TRANSACTION_COMMIT`) are **not** in this catalogue as released APIs. They are classic interfaces (clean-core level B, see [S12]); usable on-premise and in Private Cloud, not in Public Cloud. `RFC_READ_TABLE` in particular is a generic table reader with no business-level authorization; SAP does not position it as an integration API (**K**).

---

## 7. Standard authorization catalogue

| Object | Purpose | Key fields (K unless stated) | Module | Class | Ref |
| --- | --- | --- | --- | --- | --- |
| `S_SERVICE` | Start authorization for OData V2 / Gateway services (added via PFCG menu, type IWSG/IWSV) | SRV_NAME, SRV_TYPE | Cross | M | V-s [S9] |
| `S_START` | Start authorization for OData V4 services (repository object G4BA) | AUTHPGMID, AUTHOBJTYP, AUTHOBJNAM | Cross | M | V-s [S9] |
| `S_RFC` | RFC function group / module authorization | RFC_TYPE, RFC_NAME, ACTVT 16 | Cross | M | V-s [S9] |
| `S_RFCACL` | Trusted RFC (back-end in remote system) | — | Cross | O | V-s [S9] |
| `S_TCODE` | Transaction start | TCD | Cross | M | V-s [S9] |
| `S_USER_GRP` | User maintenance by user group (lock/unlock) | CLASS, ACTVT | Cross | M | K |
| `M_BEST_BSA` | PO document type | BSART, ACTVT | MM | M | V-s [S7] |
| `M_BEST_EKO` | PO purchasing organization | EKORG, ACTVT | MM | M | V-s [S7] |
| `M_BEST_EKG` | PO purchasing group | EKGRP, ACTVT | MM | M | V-s [S7] |
| `M_BEST_WRK` | PO plant | WERKS, ACTVT | MM | M | V-s [S7] |
| `M_MSEG_BWA` / `M_MSEG_WMB` | Goods movement by movement type / plant | BWART / WERKS, ACTVT | MM-IM | M | K |
| `V_VBAK_AAT` | Sales document type | AUART, ACTVT | SD | M | V-s [S7b] |
| `V_VBAK_VKO` | Sales area for sales documents | VKORG, VTWEG, SPART, ACTVT | SD | M | V-s [S7b] |
| `V_LIKP_VST` | Delivery by shipping point | VSTEL, ACTVT | LE-SHP | M | V-s [S7b] |
| `V_VBRK_FKA` | Billing type | FKART, ACTVT | SD | M | V-s [S7b] |
| `V_VBRK_VKO` | Billing by sales organization | VKORG, ACTVT | SD | M | V-s [S7b] |
| `I_QMEL` | Notification type | QMART, ACTVT | PM | M | V-s [S10] |
| `I_IWERK` | Maintenance planning plant | IWERK, ACTVT | PM | M | V-s [S10] |
| `I_SWERK` | Maintenance plant | SWERK, ACTVT | PM | M | V-s [S10] |
| `I_AUART` | Maintenance order type | AUART, ACTVT | PM | M | V-s [S10] |
| `C_AFKO_AWK` | Order type and plant (PP/PM orders) | WERKS, AUFART, ACTVT | PP/PM | M | V-s [S10] |
| `F_BKPF_BUK` | Accounting document by company code | BUKRS, ACTVT | FI | M | V-s [S10b] |
| `F_BKPF_KOA` | Accounting document by account type | KOART, ACTVT | FI | M | V-s [S10b] |
| `F_BKPF_BUP` | Posting period authorization | — | FI | O | V-s [S10b] |
| `K_CSKS` | Cost center master | — | CO | M | **NV** |
| `L_LGNUM` | LE-WM warehouse number / storage type | LGNUM, LGTYP | WM | M | **NV** |
| `Q_QMEL` | Quality notification | — | QM | M | **NV** |
| `SAP_SCM_BC_EWM_API` | EWM API business catalog (Cloud IAM, not an authorization object) | — | EWM | M (Cloud) | V-s [S15] |

Standard principles (all **M / K**): roles are maintained in PFCG and organizational levels (company code, plant, sales org…) are maintained once per role; derived roles are used to vary org levels; segregation of duties is reviewed with a tool such as SAP Access Control (GRC, **O**); authorization failures are analysed with SU53 / STAUTHTRACE; the Security Audit Log records security-relevant events.

---

## 8. SAP Fiori and CAP architecture guidelines

| # | Guideline | Class | Ref |
| --- | --- | --- | --- |
| G1 | Prefer SAP Fiori elements (list report, object page) for standard CRUD patterns; freestyle UI5 when the interaction is not covered | R | K |
| G2 | Use OData V4 for new CAP services; serve V2 only through `@cap-js-community/odata-v2-adapter` when a consumer needs it | R | V [C1] |
| G3 | Consume S/4 through CAP remote services: `cds import` of the released API's EDMX, configured `kind: odata-v2/odata` with a destination | R | V [C1] |
| G4 | Declare authorization in CDS: `@requires` for roles, `@restrict` with `grant`/`to`/`where` for instance-based rules; the runtime filters reads and returns 403 for writes to forbidden instances | R | V [C3] |
| G5 | Annotate personal data with `@PersonalData` and use `@cap-js/audit-logging` (console in dev, SAP Audit Log Service in production, transactional outbox) | R | V [C2] |
| G6 | XSUAA (or SAP Cloud Identity Services) for authentication; role collections mapped to scopes; attributes for org restriction | R | K |
| G7 | Principal propagation from BTP to S/4 (OAuth2SAMLBearer or Cloud Connector principal propagation) so S/4 checks the business user | R | K |
| G8 | Never expose destination credentials to the browser; the approuter forwards only to named destinations | M (security) | K |
| G9 | CSRF protection on all modifying requests (approuter and S/4 Gateway both require it) | M | V-s [S4] (CSRF before POST) |
| G10 | Monitoring: SAP Cloud ALM / BTP Cloud Logging for the extension; Gateway error log (`/IWFND/ERROR_LOG`), application log, AIF on the S/4 side | R | K |
| G11 | Public Cloud: only released APIs via communication arrangements; Private Cloud/on-prem: released APIs preferred, classic BAPIs allowed as clean-core level B | R | V-s [S12] |
| G12 | UI5: follow the project's UI5 tooling (ui5-mcp guidelines, UI5 linter); use the SAP Fiori design guidelines for floorplans and messaging | R | K |

---

## 9. Official source references

| Id | Source |
| --- | --- |
| S1 | SAP Help: Sales Order (A2X, OData V2) — https://help.sap.com/docs/SAP_S4HANA_CLOUD/03c04db2a7434731b7fe21dca77440da/00d244581efca007e10000000a441470.html ; on-premise: https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/f296651f454c4284ade361292c633d69/08955849dab543f38b2a5807bd5aaa82.html |
| S2 | SAP Help: Purchase Order (OData V2) – Deprecated — https://help.sap.com/docs/SAP_S4HANA_CLOUD/bb9f1469daf04bd894ab2167f8132a1a/acd2da57df6cc525e10000000a4450e5.html ; OData V4 API: Purchase Order — https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/f5d3e1005efd4e86acf9a65abf428082/dbf882e32bac456eb506bc415f0d2df1.html ; APIs in Sourcing and Procurement — https://help.sap.com/docs/SAP_S4HANA_CLOUD/bb9f1469daf04bd894ab2167f8132a1a/807238156726425dbd7f7ff8afc24da1.html |
| S3 | SAP Help: Outbound Delivery (A2X) — https://help.sap.com/docs/SAP_S4HANA_CLOUD/588780cab2774a7ab9fffca3a7f919fe/4bec9116ac56435ca1332e4a75998d51.html ; Billing Document — https://help.sap.com/docs/SAP_S4HANA_CLOUD/03c04db2a7434731b7fe21dca77440da/65680dabb62546029175655482f85edc.html |
| S4 | SAP Help: Create Maintenance Notification — https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/9a02a02d849d4b38a7320d94a71d2a22/3ee214cf240f495cb767765d1a7f773e.html ; Maintenance Order (Deprecated) — https://help.sap.com/docs/SAP_S4HANA_CLOUD/f9ba73d1b8c543c2bd2ba1666271af86/d3f02cfccf00407ab9776ea2ec2030d3.html ; Read Maintenance Order Operation (Version 2) — https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/9a02a02d849d4b38a7320d94a71d2a22/191a8a9c886d41258b8e1a42bd4213de.html ; What's New 2025 FPS01 — https://help.sap.com/doc/b870b6ebcd2e4b5890f16f4b06827064/2025.001/en-US/WN_OP2025_FPS01_EN.pdf |
| S5 | SAP Help: Production Order (Version 2) — https://help.sap.com/docs/SAP_S4HANA_CLOUD/d35113ee62644d3abee1aaec148291d9/0a4262096d2e43258df27c594bdd1468.html ; OData API: Inspection Lot — https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/f5d3e1005efd4e86acf9a65abf428082/975704bcd0e644ba839f72840da71c80.html ; Create Inspection Lot — https://help.sap.com/docs/SAP_S4HANA_CLOUD/0629fd486efa4d339f8b10603b6f1e3f/05ff5a2347fc42aa9f27f54a12677b11.html |
| S6 | SAP Help: Journal Entry – Post (Asynchronous) — https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/3ab6e6fc510f4840a5508e126ef01e22/22a267e571e948499fda007a65b27c64.html ; APIs for General Ledger Accounting — https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/3ab6e6fc510f4840a5508e126ef01e22/610d1f7204d94644950928f575782f22.html |
| S7 | SAP Help: MM – Purchase order (authorizations) — https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/d3a3eb7caa1842858bf0372e17ad3909/48c923c6f28e4a428c46a5263a5f9bcd.html ; Stock Transport Order (OData V4) — https://help.sap.com/docs/SAP_S4HANA_CLOUD/bb9f1469daf04bd894ab2167f8132a1a/807b2c79e22c4ef7a4c30c928bb3344e.html |
| S7b | SAP Help: SD – Sales order (authorizations) — https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/d3a3eb7caa1842858bf0372e17ad3909/4f6c2625a4724d33851fce5deedce565.html ; Customer Return (A2X) — https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/19d48293097f4a2589433856b034dfa5/69bd2e81cb394eb0b3d8eae85d6b4517.html |
| S8 | SAP Help: Customer Return (A2X, OData V2) — https://help.sap.com/docs/SAP_S4HANA_CLOUD/03c04db2a7434731b7fe21dca77440da/69bd2e81cb394eb0b3d8eae85d6b4517.html ; Product Master (A2X) — https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/18fe3fab96864826bfa0be0de4f65b85/74aa2b58a333a107e10000000a441470.html ; APIs for Product Master — https://help.sap.com/docs/SAP_S4HANA_CLOUD/3c916ef10fc240c9afc594b346ffaf77/ccf66cce781c4a9a988d2553da64ffa5.html ; Business Partner (A2X) — https://help.sap.com/docs/SAP_S4HANA_CLOUD/3c916ef10fc240c9afc594b346ffaf77/85043858ea0f9244e10000000a4450e5.html |
| S9 | SAP Help: Start Authorization Objects S_START, S_TCODE, and S_SERVICE — https://help.sap.com/docs/r/fd3c83ed48684640a18ac05c8ae4d016/7.2.04/en-US/2198a154126fca60e10000000a441590.html ; Security Enhancements for OData V4 — https://help.sap.com/doc/saphelp_nw75/7.5.5/de-DE/c6/dd838722ce4b8d9cc4a0741d93d864/content.htm ; Set Up Authorizations for OData Service (S_RFC/S_RFCACL) — https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/e322becd165844e5868e590bc8efafaf/f47bb60c4ae14bed98a515f17d12b061.html |
| S10 | SAP Help: PM – Maintenance order — https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/d3a3eb7caa1842858bf0372e17ad3909/edf9651b00514f4082e8aa81f83827aa.html ; PM – Maintenance notification — https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/d3a3eb7caa1842858bf0372e17ad3909/c03f981dd76f4fc7a241f17adc80758b.html ; Security Guide S/4HANA 2025 — https://help.sap.com/doc/d7c2c95f2ed2402c9efa2f58f7c233ec/2025/en-US/SEC_OP2025.pdf |
| S10b | SAP Help: Authorizations in Financial Accounting — https://help.sap.com/docs/SAP_ERP/07f61ff078e344d59d6406d7b66baed8/a138d7531a4d444de10000000a174cb4.html ; Authorization Objects — https://help.sap.com/docs/SAP_ERP/7d1c8b8d3cdb420498de0e83a4d8c0aa/9301c5536a51204be10000000a174cb4.html |
| S11 | SAP Help: SAP SuccessFactors Employee Central Integration with SAP HCM for SAP S/4HANA — https://help.sap.com/docs/successfactors-ec-s4-hcm-integration |
| S12 | SAP clean core extensibility whitepaper (2026) — https://d.dam.sap.com/a/juG2xVj/CleanCoreWhitepaper-Extensibility_2026_.pdf ; SAP Learning: clean core extensibility — https://learning.sap.com/courses/practicing-clean-core-extensibility-for-sap-s-4hana-cloud/explaining-extensibility-model-best-practices_e290f382-800e-40ef-a203-85a13115f487 ; Clean core extensibility of SAP S/4HANA Cloud Private Edition — https://www.sap.com/assetdetail/2024/10/be407a0d-dc7e-0010-bca6-c68f7e60039b.html |
| S13 | SAP Community (EWM FAQ, C1/C2 contracts) — https://community.sap.com/t5/supply-chain-management-blog-posts-by-sap/extended-warehouse-management-in-sap-s-4hana-faq-series-update-on-the-new/ba-p/14035555 (secondary source) |
| S14 | SAP Help: Operations for Material Document API — https://help.sap.com/docs/SAP_S4HANA_CLOUD/3f57e7df4a114edabffe8b2d581a59ed/1aef4e402acd4c8b8ec2ea2bfda7715b.html ; Cancel Confirmation — https://help.sap.com/docs/SAP_S4HANA_CLOUD/d35113ee62644d3abee1aaec148291d9/0396359de93c4a5e8e598135619572f8.html |
| S15 | SAP Help: Warehouse Order and Task (A2X) — https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/5aadd5aa0ed541e49b1e006d7e17919b/3f4ed3d800bb42ce9588fc7fa4051a9a.html ; Operations — https://help.sap.com/docs/SAP_S4HANA_CLOUD/c46da892efa14cea8347e9b872199d6f/de6f70f9c74d414a93af3c3825005772.html |
| S16 | SAP Community: LE-WM ending / Stock Room Management (secondary, cites SAP Notes 2577428, 2270211, 2881166, 2882809) — https://community.sap.com/t5/supply-chain-management-q-a/le-wm-is-ending-understanding-stock-room-management-vs-ewm-what-s-next-for/qaq-p/14214387 |
| S17 | SAP Help: Roles and Authorizations (S/4HANA on-premise) — https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/d0cb30f0658a42e5aeb9d1419f39cd71/f3fdeb679d05494d848dd84d178f309f.html |
| S18 | SAP Help: Enterprise Project — https://help.sap.com/docs/SAP_S4HANA_CLOUD/988903b47d7040f6ac4ec02e44bb58e4/b467d86283be4a56869f1e6784e47b64.html ; Project (on-premise) — https://help.sap.com/docs/SAP_S4HANA_ON-PREMISE/04f8d809ad314e3ea009ad2dc88b3d7f/557e39dd1e4349f8895bed39911a9f75.html |
| C1 | CAP: Remote OData services / OData V2 adapter — https://cap.cloud.sap/docs/java/cqn-services/remote-services#remote-odata-services ; https://cap.cloud.sap/docs/guides/protocols/odata#odata-v2-adapter-node |
| C2 | CAP: Audit Logging — https://cap.cloud.sap/docs/guides/security/dpp-audit-logging ; https://cap.cloud.sap/docs/plugins/#audit-logging |
| C3 | CAP: Authorization, `@restrict` and instance-based access — https://cap.cloud.sap/docs/guides/security/authorization#restrict-annotation |

---

## 10. Unverified standards register

| # | Item | Why not verified | How to verify |
| --- | --- | --- | --- |
| U1 | LE-WM compatibility-scope end date (31-12-2025 vs a 2027 date) | Only secondary SAP Community sources citing SAP Note 2577428; the note itself was not read | Read SAP Notes 2577428 and 2270211 on SAP for Me; check the customer's licence contract |
| U2 | `API_HANDLING_UNIT`, `API_PACKINGINSTRUCTION` released status | Not returned by the search | Business Accelerator Hub search; `$metadata` in the target system |
| U3 | Sales inquiry released API | Not found | Business Accelerator Hub search "Sales Inquiry" |
| U4 | `API_PROJECT_V3` (classic PS on-premise) | Only a search summary mentioned it | Business Accelerator Hub; `/IWFND/MAINT_SERVICE` |
| U5 | `API_ENTERPRISE_PROJECT_SRV;v=0002` on-premise / PCE availability | Only Cloud documentation seen | On-premise SAP Help API list; target system |
| U6 | Authorization objects `K_CSKS`, `K_ORDER`, `L_LGNUM`, `Q_QMEL`, `M_MSEG_BWA`, `M_MSEG_WMB`, `S_USER_GRP` | Not returned by the search | SU21 in the target system |
| U7 | Exact required objects per API (e.g. the PO V4 API lists only `M_BEST_BSA` while the STO API lists four `M_BEST_*` objects) | Conflicting SAP pages | STAUTHTRACE during a READ-ONLY call; per-API "Authorizations" section on SAP Help |
| U8 | Purchase Requisition API technical name | Page title seen, name not read | SAP Help "OData V2 API: Purchase Requisition" |
| U9 | Cost center / profit center API names | Not searched in detail | Business Accelerator Hub |
| U10 | All table names in section 5 and all T-codes marked K | Domain knowledge, not checked this session | SE11 / SE93 in the target system |
| U11 | Standard sample configuration values (order types PM01, RE, notification types M1–M3) | Customer configuration may differ | SPRO / customizing tables in the target system |
| U12 | Whether the target system is Private Cloud or on-premise, and its exact FPS | Project record only [doc] | `SAP_BASIS` / `S4CORE` component level in System → Status |
| U13 | `RFC_READ_TABLE` positioning (not an integration API) | Domain knowledge | SAP Notes on `RFC_READ_TABLE` (search SAP for Me) |
