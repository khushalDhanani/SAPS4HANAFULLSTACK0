# Full project scan with every project skill, 2026-12-25

> The AI feature was removed on 2026-12-26; its parts below are history.

- **Scope:** the whole repository at commit `2c68a0b6` (branch `stable`), one pass per skill in `skills/`.
- **Mode:** read-only for code. No fix, commit, push, SAP call, deployment or live AI call was made.
- **Status:** PARTIAL. The code scan is finished. SAP, the running server and the browser were not checked (see [Coverage](#coverage)).
- **Handling:** finding S1 describes an open security weakness, and work status records the repository as public. Do not push this file before the owner has reviewed it, or before S1 is fixed.

**CONFIRMED** means the code path was traced, or a local check showed the behaviour. **NOT VERIFIED** means the code suggests it, but something outside the code decides it. **KNOWN** means the project records already describe it. Effort: S = up to half a day, M = one to two days, L = more.

## Result

One critical, two high, eight medium and fourteen low findings. S3 (high) and U9 (low) were already known. Lint, UI5 lint, the CDS build, the secret scan and all tests pass, so none of these findings is caught by an existing check.

## Top 10 risks

| # | Finding | Severity | Why it matters |
| --- | --- | --- | --- |
| 1 | S1 | Critical | A signed-in user can make SAP calls run as the technical user |
| 2 | S2 | High | Seven create actions can produce a second SAP document when a request is repeated |
| 3 | S3 | High, KNOWN | Customer returns lose reason, reference and storage location, and the user sees plain success |
| 4 | S4 | Medium | Plant patterns such as `11*` can be saved but block the user from every plant |
| 5 | S5 | Medium | Fields SAP cannot store on a sales order are dropped without telling the user |
| 6 | S6 | Medium | An invented customer reference is posted to SAP |
| 7 | U1 | Medium | Searching for a name with an apostrophe fails |
| 8 | P1 | Medium | A failed drawing upload leaves an SAP document behind |
| 9 | A1 | Medium | Nothing limits how many AI requests one user can send |
| 10 | U2 | Medium | Screen reader users meet input fields without a name |

`SAP_ALL` on the connection user (register H4, KNOWN) makes risk 1 much worse. Fix S1 first; it does not depend on the SAP Basis work for H4.

## Findings by module

### SAP connection, sign-in and authorization

#### S1. A Bearer header switches SAP calls to the technical user

- **Severity:** Critical · **Skill:** sap-s4hana-integration, sap-cap · **Status:** CONFIRMED offline · **Effort:** S
- **Update 2026-12-25 15:08 IST:** fixed in `SapRequestContext.js` with two tests, commit `2cba45ba`. Not deployed, not tried with SAP. The text below describes the state before the fix.
- **Where:** `srv/integration/s4hana/SapRequestContext.js:98-103`, `srv/auth/selfHostedAuth.js:12-17`, `srv/integration/s4hana/S4DestinationResolver.js:36-48`, `srv/integration/s4hana/RfcClient.js:143-167`
- **Problem:** in production, the code uses the "user token" mode whenever a request carries a Bearer token, before it looks at the user's SAP session. That mode was made for BTP. On the self-hosted server it falls back to the technical connection user. The token is not checked, and self-hosted sign-in ignores the header, so the user stays signed in through the cookie.
- **Evidence:** a local script with placeholder values and no network. Without the header, HTTP and RFC calls used the session user. With `Bearer x`, both used the technical user.
- **Impact:** the user's own SAP authorizations no longer apply, and SAP records the technical user as the author. App roles, plant limits and the CSRF check still apply.
- **Not checked:** the live server. No rule that removes the header was found in `docker/`.
- **Fix:** use the user token mode only when the app runs on BTP. Add a test with a session and a Bearer header in self-hosted mode.

#### S4. Plant and warehouse patterns lock users out

- **Severity:** Medium · **Skill:** sap-cap · **Status:** CONFIRMED offline · **Effort:** S
- **Where:** `srv/auth/scope.js:50-53`, `srv/auth/scope.js:98-101`, `srv/auth/authorization/scopeResolver.js:41-56`, `srv/auth/authorization/policyValidator.js:21`
- **Problem:** the validator accepts `11*`, and the central rights check understands patterns and ranges. The plant check used by deliveries, handling units, labels and maintenance orders compares exact text only.
- **Evidence:** with scope `11*` or `1100..1199`, plant 1120 was refused. With scope `1120` it was allowed.
- **Impact:** an administrator saves a valid-looking limit and the user can no longer work. It fails on the safe side: no extra access. Whether such values are stored today was not checked.
- **Fix:** use the existing pattern function in `scope.js` too.
- **Update 2026-12-25 15:28 IST:** fixed locally; the owner approved the authorization change. The fix above was not enough: the existing function could widen access when two limits overlap (`11*` with `1100..2000`), and lists and plant fields need real plant codes. Both are covered.

### Sales, returns and deliveries

#### S2. Seven create actions have no duplicate protection

- **Severity:** High · **Skill:** sap-s4hana-integration · **Status:** CONFIRMED · **Effort:** M
- **Where:**
  - customer return: `srv/sd/customer-return/handlers/customerReturn.handler.js:208`
  - billing document: `srv/le/outbound-delivery/handlers/outboundDelivery.handler.js:175`
  - delivery without reference: `srv/le/outbound-delivery/handlers/outboundDelivery.handler.js:256`
  - sales inquiry: `srv/sd/sales-inquiry/handlers/salesInquiry.handler.js:52`
  - handling unit: `srv/wm/handling-unit/service.js:29`
  - packing instruction: `srv/wm/packing-instruction/service.js:20`
  - drawing upload: `srv/pm/maintenance-order/service.js:202`
- **Problem:** purchase order, sales order, delivery with reference, maintenance order and notification claim a key before they write. These seven do not. Changes such as `addOperation` and `addComponent` (`srv/pm/maintenance-order/service.js:60-71`) do not either.
- **Impact:** a repeated request can create a second document. The forms have a busy state or block a second submit after an unconfirmed answer, which lowers the risk but does not cover a second tab, a reload or a direct API call. SAP may refuse some duplicates itself, for example a second invoice; this was not verified.
- **Relation to a known item:** the open item "writes accepted without `Idempotency-Key`" covers only the flows that support a key. Setting `IDEMPOTENCY_KEY_MODE=enforce` would not protect these seven.
- **Fix:** wrap them in `withOptionalIdempotency` and send a key from the form, as sales order does.
- **Update 2026-12-25 15:39 IST:** fixed locally for customer return, billing document, delivery without reference and sales inquiry. Open: handling unit, packing instruction, drawing upload and maintenance order changes. A second tab or a reload gets a new key and is not covered.
- **Update 2026-12-25 15:46 IST:** also fixed locally for handling unit, packing instruction and drawing upload. Open: changes to maintenance orders, and pack and unpack.
- **Update 2026-12-25 16:56 IST:** also fixed locally for adding an operation or component, and for pack and unpack. Release, schedule, technical completion and cost center set a value and are left out.

#### S3. Customer returns lose the reason, reference and storage location (KNOWN)

- **Severity:** High · **Skill:** sap-s4hana-api-discovery · **Status:** CONFIRMED, KNOWN (gap G-SD4, remediation R1-1) · **Effort:** M
- **Where:** `srv/integration/s4hana/sd/customer-return/CustomerReturnWriter.js:110-120`, `srv/sd/customer-return/handlers/customerReturn.handler.js:252-257`
- **New detail:** the form requires a reason, and then reports "successfully created and verified" although the default route never sends it. The user gets no warning.
- **Update 2026-12-25 15:14 IST:** the app now names the missing entries in a warning (local change). The entries still do not reach SAP.
- **Update 2026-12-25 16:17 IST:** READ-ONLY check of the two routes. The BAPI route stores the reason, the reference and the storage location, but no price: the sales price `ZPR1` is entered by hand and has no condition record, and the app does not send it. The released `API_CUSTOMER_RETURN_SRV` is still not registered in Gateway. The route waits for the owner's decision.
- **Update 2026-12-25 16:23 IST:** the owner chose the BAPI route. It now takes the price from the referenced SAP document (local change). It is not the default until one approved live create proves it.
- **Impact:** credit memos without a link to the original sale, and return statistics without reasons.
- **Fix:** decide on the route that carries these fields; it needs a written go for a live proof. Until then, show a warning in the success message (effort S).

#### S5. Sales order fields are dropped without telling the user

- **Severity:** Medium · **Skill:** sap-s4hana-integration, sap-fiori-guidelines · **Status:** CONFIRMED · **Effort:** S
- **Where:** `srv/integration/s4hana/sd/sales-inquiry/SalesOrderDocumentCreator.js:144-155`, `srv/integration/s4hana/sd/sales-inquiry/SalesOrderDocumentCreator.js:277`, `srv/sd/sales-order/handlers/salesOrder.handler.js:73-79`
- **Problem:** the writer lists the entered fields that the SAP service cannot take. The handler returns only the order number, so the list ends in the server log.
- **Update 2026-12-25 15:14 IST:** fixed locally. The app names the lost entries that the user had changed.
- **Impact:** the user believes the order holds data that SAP never received.
- **Fix:** return the list and show it in the success message.

#### S6. An invented customer reference is posted

- **Severity:** Medium · **Skill:** sap-s4hana-integration · **Status:** CONFIRMED · **Effort:** S
- **Where:** `srv/integration/s4hana/sd/customer-return/CustomerReturnWriter.js:116-118`
- **Problem:** when the customer reference is empty, the app sends `RET-` and six digits of the clock as the customer's purchase order number.
- **Impact:** a number the customer never gave stands in SAP and may appear on documents.
- **Fix:** ask for the reference, or leave it empty if SAP allows that (**Not verified**).
- **Update 2026-12-25 15:19 IST:** fixed locally. The reference is mandatory in the form and on the server; the invented number is removed.

### Maintenance orders, notifications and drawings

#### P1. A failed upload leaves an SAP document behind

- **Severity:** Medium · **Skill:** sap-s4hana-integration · **Status:** CONFIRMED from code · **Effort:** M
- **Where:** `srv/pm/maintenance-order/service.js:202-270`
- **Problem:** three steps follow each other: create the SAP document, check in the file, save the app row. There is no clean-up or resume if step two or three fails.
- **Impact:** SAP documents without a file, or files the app does not list. A second try can create one more.
- **Fix:** record the document number before the check-in and let the retry continue from there. Do this together with S2.
- **Update 2026-12-25 15:46 IST:** fixed locally. A retry from the same dialog continues with the same SAP document.

#### P2. Drawing lists read the whole table

- **Severity:** Medium · **Skill:** sap-cap · **Status:** CONFIRMED from code; load not measured · **Effort:** S
- **Where:** `srv/pm/maintenance-order/service.js:128-155`, `srv/pm/maintenance-order/service.js:105-126`
- **Problem:** every drawing row is read and filtered in memory. Without an order filter, limited users also cause one SAP read per order, one after another. The screen always passes an order, so the slow case needs a direct API call.
- **Fix:** put the filters and a row limit into the database query.
- **Update 2026-12-25 15:46 IST:** fixed locally, newest 500 rows. The single SAP reads per order without an order filter remain.
- **Update 2026-12-25 16:56 IST:** the reads per order are fixed locally: one SAP read per 50 orders.

#### Low findings

| ID | Skill | Where | Problem and impact | Fix | Effort | Status |
| --- | --- | --- | --- | --- | --- | --- |
| P3 | sap-s4hana-integration | `srv/integration/s4hana/pm/maintenance-notification/MaintenanceNotificationAdapter.js:496` | "Reported by" reads at most 500 SAP users and searches only those. Later users cannot be found, and nothing says so | Search in SAP, or show that the list is cut | S | **Corrected and fixed locally 2026-12-25 16:11 IST:** SAP has 283 users, so nothing was cut. The real fault: SAP returned no names, so a search by name found nobody |
| P4 | sap-s4hana-integration | `srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter.js:671-676` | Order priorities are fixed in code, while notifications read them from SAP. They can differ from SAP settings | Reuse the notification reader | S | CONFIRMED; fixed locally |
| P5 | sap-s4hana-integration | `srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter.js:878-880` | Cost center search falls back to controlling area `1000` | Require the area | S | CONFIRMED; fixed locally |
| P6 | sap-cap | `srv/pm/maintenance-order/service.js:225` | `PM_DMS_GOS_ATTACH_ENABLED` is not in any example environment file, so operators cannot know it exists | Document it | S | CONFIRMED; fixed locally |

### User interface

#### U1. An apostrophe breaks search

- **Severity:** Medium · **Skill:** sap-ui5 · **Status:** CONFIRMED offline · **Effort:** S
- **Where:** `app/fiori-app/webapp/modules/sd/customer-return/service/CustomerReturnService.js:78`, `:87` and `:122`; `app/fiori-app/webapp/modules/pm/maintenance-notification/controller/CreateMaintenanceNotification.controller.js:365`, `:405`, `:450`, `:534` and `:632`
- **Problem:** the search text goes into the address without doubling the apostrophe. The CAP parser refuses `O'Brien` with "Invalid resource path" and accepts `O''Brien`.
- **Impact:** a customer, material or equipment with an apostrophe cannot be searched. This is not a security hole: the request is refused.
- **Fix:** use one shared helper. The maintenance order screens already have it (`app/fiori-app/webapp/modules/pm/PmListState.js:14`). The same pattern with codes instead of free text occurs in the sales order, sales inquiry, delivery, purchase order and admin services.
- **Update 2026-12-25 15:28 IST:** fixed locally for free-text searches. The code fields listed above are still open (recorded in `WORKSTATUS.md`).
- **Update 2026-12-25 16:56 IST:** the code fields are fixed locally as well.

#### U2. Input fields without a name for screen readers

- **Severity:** Medium · **Skill:** ui5-best-practices-accessibility · **Status:** CONFIRMED in the views; not tested with a screen reader · **Effort:** M
- **Where:** 92 fields have no linked label. 60 of them have a placeholder or tooltip as a weak substitute; 32 have nothing. Examples: `app/fiori-app/webapp/modules/sd/customer-return/view/CreateCustomerReturn.view.xml:230-240`, `app/fiori-app/webapp/modules/admin/role-rights/scopes/ScopesTab.fragment.xml:9`, `app/fiori-app/webapp/modules/wm/packing-instruction/view/CreatePackingInstructionDialog.fragment.xml:47-49`
- **Impact:** in item tables and on the Roles and Rights tabs, a screen reader says "edit" or "combo box" without saying which field it is.
- **Fix:** add `ariaLabelledBy` that points to the column header or the visible label. Start with the 32.
- **Update 2026-12-25 16:00 IST:** fixed locally. **Correction:** the item tables were not affected. The browser shows that UI5 1.136 names a field in a table row from its column header, so those fields already had a name. The toolbar fields on the Roles and Rights and SAP Logs tabs had no linked label. Five fields grouped in a box inside a form, which the scan had missed, were read only by their placeholder.

#### Low findings

| ID | Skill | Where | Problem and impact | Fix | Effort | Status |
| --- | --- | --- | --- | --- | --- | --- |
| U3 | accessibility | 24 tables and lists, for example `app/fiori-app/webapp/modules/mm/purchase-order/view/CreatePurchaseOrder.view.xml:226` | No header or name, so screen readers cannot tell tables apart | Add `ariaLabelledBy` | S | CONFIRMED in views; fixed locally |
| U4 | accessibility | 29 pages, no `landmarkInfo` anywhere in the app | Screen reader users cannot jump between page areas by name | Add it to the page template first | M | **Corrected and fixed locally 2026-12-25 16:56 IST:** 27 views; three object pages already had a main area, with the same name on each |
| U5 | accessibility | 16 dialogs, for example `app/fiori-app/webapp/fragment/SapPasswordDialog.fragment.xml:5` | No `initialFocus`. Commit `2c68a0b6` says "all UI5 dialogs" but covers nine. UI5 then picks the first field itself, so the effect is small | Set it where the first field is wrong | S | CONFIRMED; fixed locally in the four dialogs where it matters |
| U6 | accessibility | `app/fiori-app/webapp/modules/pm/maintenance-order/fragment/DrawingPreviewDialog.fragment.xml:16` | Preview image has no alternative text | Add `alt` with the file name | S | CONFIRMED; fixed locally |
| U7 | ui5-best-practices | 28 `SimpleForm` uses in 21 files, for example `app/fiori-app/webapp/view/Login.view.xml:46` | The skill asks for `Form` with `ColumnLayout`. No user impact seen | Change only when a form is edited anyway | L | CONFIRMED |
| U8 | sap-fiori-guidelines | 12 views with more than one emphasized button, for example `app/fiori-app/webapp/modules/le/outbound-delivery/view/OrdersDueForDelivery.view.xml` | The main action may be unclear. Some buttons may never be visible together | Check on screen first | S | Fixed locally 2026-12-25 16:56 IST in the eight views of the approved list; the purchase order list still shows two |
| U9 | sap-ui5 | `app/fiori-app/webapp/modules/pm/maintenance-order/view/MaintenanceOrderDetail.view.xml:146-189` and 22 messages in controllers | Fixed English texts, not translatable | Move to both i18n files | S | CONFIRMED, KNOWN; fixed locally |

### AI assistant

#### A1. No request limit for the AI chat

- **Severity:** Medium · **Skill:** sap-ai-integration-privacy · **Status:** CONFIRMED · **Effort:** S
- **Where:** `srv/ai/service.js`; the only request limiter in the server is `srv/common/health.js:229`
- **Problem:** each request may carry a system text of 96,000 characters and 20 messages. Nothing counts requests per user.
- **Impact:** one user or a faulty script can cause high provider costs. AI is off by default in production, so this counts from the day it is switched on.
- **Fix:** reuse the installed `express-rate-limit` per signed-in user.
- **Update 2026-12-25 15:50 IST:** fixed locally, 60 requests per user and hour (`AI_MAX_REQUESTS_PER_HOUR`). It limits the number of requests, not their size or cost.

**Already open (KNOWN), not repeated as findings:** the browser sends the full system text; names are not masked before data leaves the app; privacy and retention terms of the provider are unverified (F-08); status counts may include rows outside the user's limits.

**Checked and good:** AI answers are shown with `sanitizeContent="false"` (`app/fiori-app/webapp/modules/mm/purchase-order/view/AskAIDialog.fragment.xml:102`), but all text is escaped first and only `http`, `https` and purchase order links are created (`app/fiori-app/webapp/modules/mm/purchase-order/controller/PurchaseOrderAiStream.js:38-80`).

### Tests, documents and tools

| ID | Skill | Where | Problem and impact | Fix | Effort | Status |
| --- | --- | --- | --- | --- | --- | --- |
| T1 | sap-test-validation | `docs/e2e-coverage-matrix.md` | 19 of 61 service actions are missing from the matrix, among them all maintenance notification actions and most maintenance order actions. The guard test checks routes only | Add them and extend the test | S | CONFIRMED; fixed locally. **Corrected 2026-12-25 16:15 IST:** 24 of 61 were missing, not 19. Two rows also called a maintenance screen read-only although it changes SAP data |
| T2 | sap-test-validation | `srv/integration/s4hana/sapKey.js`, `srv/integration/s4hana/wm/HandlingUnitAdapter.js` | Total coverage is good, but few branches are tested in code that builds SAP filters and writes handling units (50% and 39%) | Test the error paths first | M | CONFIRMED; fixed locally (100% and 94%) |

T3 is a tool issue: `skills/sap-fiori-guidelines/SKILL.md:47-51` points to `references/*.md` files that are not in the repository, so agents work with part of the rules. Fix: add the files or remove the links. Low, S, CONFIRMED. **Update 2026-12-25 16:15 IST:** fixed locally; the links are removed and the skill names the sources to use instead.

**Dead code candidates, NOT VERIFIED:** 92 text keys have no literal use in the app, mainly old maintenance texts (`maintOrders*`, `maintNotif*`). Some, such as `adminDateFormat*`, are built at run time, so check each key before removing it. No unused server module, skipped test or oversized unit test file was found.

### Clean core

No new finding. The app runs outside SAP and calls SAP through services, which fits the clean core idea. Its weak side is known and described in `docs/architecture/sap-s4hana-2024-standard-baseline.md`: many reads use `RFC_READ_TABLE` on SAP tables, and several writes use classic BAPIs. Both can break with an SAP upgrade. Replace them one at a time when a released API is proven; do not start a separate project for it.

### Bank integration and integration cards

**N/A.** No bank code and no `sap.card` code exists.

## Open question

An HTTP 500 answer to an SAP write is recorded as refused, so the same key may be sent again (`srv/common/transactionAttempt.js`). Whether SAP can answer 500 after it has saved a document is **NOT VERIFIED**, so this is not counted as a finding.

**Update 2026-12-25 16:56 IST:** changed locally. A 500 without a business reason now counts as open, so the same key is not sent again. How SAP really behaves is still **NOT VERIFIED**.

## Known open items seen again

These are in `WORKSTATUS.md` or earlier audits and were not counted: `SAP_ALL` on the connection user (H4), off-server backup copy (H5), personal data in Git history, writes accepted without a key, ten red SAP round-trip routes, list totals outside user limits, no retention rule for `TransactionAttempt`, and very large files (M-F).

## Rule conflicts

- `AGENTS.md` asks for a `WORKSTATUS.md` entry after every change. The task allowed only this report and its index row. The entry is **missing on purpose** and must be added when the report is committed.
- `ui5-best-practices` allows changing only the base text file in some cases. `AGENTS.md` requires both i18n files. `AGENTS.md` wins.
- `sap-ai-integration-privacy`, `sap-cap` and the SAP skills showed no conflict with `AGENTS.md`.

## Coverage

"Full" means the file was read completely. "Search" means a pattern search, with the hits used in this report read in context.

| Skill | Area | Checked | Not checked |
| --- | --- | --- | --- |
| sap-s4hana-integration, sap-s4hana-api-discovery | `srv/integration/s4hana/` (84 files) | Full: connection, session, error, rollback and main write files. Search: the rest | No SAP call, not even a read. Service metadata was not compared with the live system. `DmsDocumentAdapter`, `MaintenanceNotificationAdapter` and `UserManagementAdapter` were read in part |
| sap-cap | `srv/`, `db/` | Full: sign-in, session, CSRF, start-up guards, duplicate protection and most write handlers. Nearly full: `capEnforcer.js`. CDS build passes | Role sync (`userRoleSync.js`, 1,835 lines) and role administration: search only. Entity files in `db/`: build only. No database was queried |
| sap-ui5, ui5-best-practices | `app/fiori-app/webapp/` (165 JS, 66 XML) | A script checked every view. Manifest valid, UI5 lint clean, both text files have the same 1,821 keys | Most controllers: search only |
| sap-fiori-guidelines | same | Buttons, dialogs, forms, fixed texts | Look and behaviour on screen; the skill's own reference files are missing (T3) |
| ui5-best-practices-accessibility | same | Labels, names, landmarks, focus, images | Heading order, keyboard shortcuts, announcements, target size, contrast, screen reader. The skill's topic files were not read |
| sap-ai-integration-privacy | `srv/ai/`, AI client, chat screens | Service, client, chat and answer display: full. Prompt: in part | Live provider calls, provider contract, `PurchaseOrderAiDataFetcher.js` |
| sap-test-validation | `test/`, CI, matrix | Tests, coverage, matrix, skipped tests, unused modules | Browser E2E, SAP round trips, performance, PostgreSQL restore drill |
| clean-core-general | SAP interfaces in use | List of function modules, tables and services | ABAP sources in `docs/abap/` and `mta/` were not reviewed |
| bank-integration, integration cards | whole repository | Searched | N/A, no such code |

Also not done: checks on the live server, UI5 and MTA builds, and the online dependency scan.

### Checks run

| Check | Result |
| --- | --- |
| `npm run lint` | exit 0 |
| `npm --prefix app/fiori-app run lint` | exit 0, no findings |
| `cds compile srv db --to csn` | exit 0 |
| `npm run scan:secrets` | exit 0, 1,559 files, 0 secrets |
| Unit tests | 406 of 406 suites, 5,023 passed, 13 skipped; line coverage 98.15% (gate: above 98%) |
| `npm run test:coverage` | 456 of 456 suites, 5,569 passed, 13 skipped; line coverage 98.54% |
| UI5 manifest validation | valid |

## Fix plan

Each batch is one small, separately reviewable change with its own tests. Batches marked "go" need a written go before any live SAP write.

| Batch | Content | Findings | Effort | Needs |
| --- | --- | --- | --- | --- |
| 1 | Stop the switch to the technical user, with a test (committed) | S1 | S | Approval to push and deploy |
| 2 | Tell the user what SAP did not receive ; stop inventing a reference (both done locally) | S3 (warning), S5, S6 | S | Approval to commit |
| 3 | Fix plant patterns and apostrophes (done locally) | S4, U1 | M | – (approved) |
| 4 | Duplicate protection: returns, billing, delivery without reference, inquiry (done locally) | S2 | M | go, for the live proof |
| 5 | Duplicate protection: handling unit, packing instruction, drawing; resume a failed upload; faster lists (done locally) | S2, P1, P2 | M | go, for the live proof |
| 6 | AI request limit (done locally) | A1 | S | Before AI is switched on |
| 7 | Names for the 32 fields, then tables, image and dialogs (done locally) | U2, U3, U5, U6 | M | Screen reader check |
| 8 | Maintenance clean-up: texts, priorities, user search, variable (done locally) | P3 to P6, U9 | S | – |
| 9 | Matrix, branch tests, skill files (done locally) | T1 to T3 | M | – |
| 10 | Permanent route for customer returns | S3 | M | Decision and go |

Leave U7 until those screens are changed anyway. **Update 2026-12-25 16:56 IST:** U4, U8 and the rest of S2, P2 and U1 are done locally.
