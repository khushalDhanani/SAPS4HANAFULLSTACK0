# Stage 5: Initial Zoom Out Review

**Target:** `docs/sap-inquiry-service-extension-spec.md` (lines 1..110, the whole file)
**Date:** 2026-12-10
**GoldfishContext:** none. The target has no Markdown links.

**Reviewers.** Both ran in parallel, each in a fresh context, and read the repository only.
- `egm-zoom-out`, against `zoom-out-standard`
- `egm-inventive-catalyst`, in REVIEW mode

**Main-session check.**
- `SalesInquiryRfcCreator.js:8-10,22` creates inquiries through `BAPI_INQUIRY_CREATEFROMDATA2`. The reason given: "Lean Order … refuses inquiry document types on this system". The code refuses PortOfLoading, PortOfDischarge and ContactPerson.
- `salesInquiryDocumentCreator.js:61-65` returns fixed capabilities and does not read `$metadata`.
- Line 81 of the target names a personal SAP user.

## Verdict: the doc's premise is out of date. Do not send it to SD development as written.

The doc asks SAP to extend `LORD_ODATA_ORDER_SRV`. The app no longer creates inquiries through that service, and on this system it cannot, so a delivered extension would change nothing in the app. The real gap is in the BAPI route the app uses now.

There is no evidence the request was ever sent. The last decision point is `docs/archive/WORKSTATUS-archive-2026-10-31.md:2110-2111`: "BLOCKED on SAP development". This conclusion is INFERRED from the absence of any later record.

**Recommendation from both reviewers:**
1. Move this file to `docs/archive/`, with a status line saying the BAPI route superseded it.
2. If complete ZIN inquiries are still wanted, write a new, short change request for the BAPI route (see A1). This is a user decision.
3. Fix the links: `docs/archive/ticket-vtaa-copy-control-zin-zqt.md:67`, which is broken today and would work after the move; `docs/e2e-coverage-matrix.md:74`; and `salesInquiryODataHelper.js:6-7`.

## 🔴 Blockers

**A1. The request targets the wrong interface (lines 9–12 and 35–37).**
- The doc says: "The application creates Sales Inquiries … through the OData service `LORD_ODATA_ORDER_SRV`". It also says: "The property names below are what the application already sends."
- Neither is true. The app sends BAPI fields such as `QT_VALID_T` and `CUST_GRP2` (`SalesInquiryRfcCreator.js:39-44`) through `BAPI_INQUIRY_CREATEFROMDATA2`.
- The route switched in `WORKSTATUS-archive-2026-10-31.md:2107` and `WORKSTATUS-archive-2026-11-16.md:1932-1935`.
- The inventive catalyst suggests a BAPI route that may need little or no ABAP:

| Field | Route | Status |
|---|---|---|
| KVGR2 (`CUST_GRP2`) | BAPI header | Already sent |
| BNDDT (`QT_VALID_T`) | BAPI header | Already sent |
| Contact person `ZP` | Extra `INQUIRY_PARTNERS` row | **Not verified**. Today only AG/WE are sent (`:63-64`). The archive at :2106 calls it a standard input, yet the code refuses it. |
| `ZZPORTOFL` / `ZZPORTOFD` | `EXTENSIONIN` with `BAPE_VBAK`/`BAPE_VBAKX` appends: a DDIC append plus a BAdI mapping | **Not verified** on <SAP_DEV_SYSTEM> |

- Even with this route, inquiry create is still blocked by `SLS_LORD 009` according to `docs/e2e-coverage-matrix.md:74`. The new change request must cover that cause too.

**A2. Lines 64–77 describe behaviour the code no longer has.**
- The doc says the app "reads the service's `$metadata` once per process … After the transport it automatically requires and transmits them".
- In the code, `getInquiryCreationCapabilities()` is a fixed constant (`salesInquiryDocumentCreator.js:61-65`). It has no `BindingPeriodValidityEndDate`. An SAP transport would need an app code change and a redeploy.
- The check on line 77 ("returns `true` for all five fields") can never pass.
- This also contradicts line 3 ("nothing in the app depends on it"). Both statements are wrong: the e2e matrix (`:74`) and `salesInquiryODataHelper.js:6-7` still name this doc as the blocker.

## 🟡 Major

- **A3. Line 81 names a personal SAP username.** This breaks `AGENTS.md:120` ("Never … commit usernames"). Fix: "a developer user without a personnel number (infotype 0105)". The edit needs your approval, and the name stays in git history.
- **A4. Lines 5, 18, 68, 74 and 86 name the system and clients** (<SAP_DEV_SYSTEM>, <SAP_DEV_CLIENT>/<SAP_OTHER_CLIENT>). They also contain DEV document numbers (lines 18–20).
  - This conflicts with the wording of `AGENTS.md:120` ("SAP clients"). `AGENTS.md:132`, though, requires documenting the client, and other tracked docs name it as well (`docs/e2e-coverage-matrix.md:74`).
  - Lower risk: these are identifiers, not credentials or hosts.
  - Fix: use neutral labels, or record a documentation exception next to `AGENTS.md:120`. Either needs a **user decision**.
- **A5. Lines 85–110 hold quotation material for a feature that was removed.**
  - No quotation code is left under `srv/`.
  - The VTAA block repeats `docs/archive/ticket-vtaa-copy-control-zin-zqt.md:38-52`.
  - Fix: remove it, and keep the archived ticket as the single source.
  - The catalyst adds that the VTAA fix is not the only option. Others are customizing Z2 so the port fields do not block, or sending the ports when the quotation is created. Both are **Not verified**.
- **A6. Lines 47–62 contain more scope than a change request needs.**
  - Value-help sets are requested.
  - A "MANDATORY" read-back is requested, but the app can already read most of the fields:
    - `SD_F2369_INQY_FS_SRV` exposes `BindingPeriodValidityEndDate` and `ContactPerson` (`srv/external/SD_F2369_INQY_FS_SRV.csn:154,645`).
    - The RFC VBAK read-back (`SalesInquiryRfcCreator.js:126-129`) could add KVGR2 and the `ZZ*` columns.
  - Fix: drop both.

## 🟢 Nits

- "four values" (lines 51, 66–68) vs "five properties" (lines 39–45, 77). The two counts disagree.
- Lines 10–16: the doc does not ask SD functional whether the `SLS_LORD/166` reference block is driven by customizing (incompletion status groups). **Not verified.**
- No released sales-inquiry API exists in the repo's records (`sap-s4hana-2024-standard-baseline.md:219,445`; `sap-functional-gap-analysis-stage3.md:136`). Say so in the doc, as the reason a classic interface is needed.
- Still valid and worth keeping in any new change request:
  - the required-fields table (lines 22–31);
  - the evidence (lines 14–20);
  - Plant per item;
  - no defaults;
  - VA22 `ZSDM001/019` as a separate item.

## Not checked

- No live SAP access. Not verified:
  - BAPI `EXTENSIONIN`/`BAPE_VBAK` on <SAP_DEV_SYSTEM>;
  - whether ZP is accepted through the BAPI partners table;
  - whether incompletion status groups control referencing;
  - `API_SALES_QUOTATION_SRV` with `ZZ*` fields;
  - whether `API_SALES_INQUIRY_SRV` exists.
- Whether the change request was sent outside the repo (by email or ticket).
- `catalog-creatable.csv` is not in the repo, and `creatable-services.xlsx` was not opened.

## Note

This is the same feature as the open 401 issue (Sales Inquiry reads in `salesInquiryCatalogReader.js:86`). That issue is about reads; this doc is about create. They are independent.
