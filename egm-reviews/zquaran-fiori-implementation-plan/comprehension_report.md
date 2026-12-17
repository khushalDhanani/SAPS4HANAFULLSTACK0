# Stage 6: Comprehension Test

**Target:** `docs/zquaran-fiori-implementation-plan.md`
**FeatureRange:** lines 1..93. **DetailedRange:** N/A.
**Date:** 2026-12-11
**Reviewer:** `egm-comprehension`, run in a fresh context. It read only the target, as a developer newly assigned to build the plan. It was given no standard and no context files.

## What the reader would build

The reader understood the plan as follows. Add a "Print Quarantine Labels" screen to the Fiori app. The user enters a material document number and an optional 50-character text. Preview shows a PDF that SAP Adobe form ZMM_AF_017 produced, and the user can print it in the browser or download it. The PDF is never rebuilt in JavaScript.

The request path is Fiori → a new CAP service under `srv/mm/quarantine-label` (validation, then a server-side plant check) → an adapter under `srv/integration/s4hana/mm/` → an SAP interface that returns the PDF.

The plan has four gated phases. Everything after phase 1 stops if no SAP interface that returns a PDF can be found or approved.

## Current vs decided vs open, as the reader judged it

| Category | Reader's view | Confidence |
|---|---|---|
| Current SAP evidence (ZQUARAN → ZMM_R_062, F01 form call, PDF capture commented out, no year, no V2/V4 service) | Current | High |
| Constraints (SAP form only, no SUBMIT, no JS duplication, plant scope on the server, no persistence, no new package, one document per request, write gate) | Decided | High |
| Browser printing, MM placement, paths in lines 63–69, PDFViewer | Proposed | Medium |
| Year key, P_TEXT meaning, multi-plant handling, roles, reprint audit, label count, SAP interface, media type, endpoints, destination | Open | High |

**Every row except the evidence row is now wrong.** Stage 5 found the plan already built. The year, roles, plant scope, print policy and media type were all decided on 2026-10-26. The paths are `wm/`, not `mm/`. The shipping route breaks the "no JS duplication" rule. Read on its own, the doc misleads a new developer on nearly every point outside its evidence section.

## Comprehension failures

### 🔴 Blockers

- **L27, phase 1 step 4.** "Prepare a minimal ABAP interface proposal … separately authorized scope". The evidence (L16, L19) makes this the likely critical path, yet the doc never says:
  - who writes or approves the ABAP;
  - what the "separate authorization" is;
  - whether the developer is expected to have ADT access;
  - what the proposal must contain.
- **L28 and L83, the written "go".** The doc never says who grants it, how, or where it is recorded. A proof render may create spool records, which counts as a side effect, so phase 1 step 5 cannot start.

### 🟡 Major

- **L9.** "The working proposal from the conversation" gives no reference to that conversation. "Dependent behavior" is undefined: it is unclear whether it covers the preview or only the print button.
- **L17.** It does not say who decides the year behavior, or what the options are.
- **L18.** "Preserve reviewed evidence" names no target location. The files in `/private/tmp` may be gone.
- **L19.** It does not name the system or client, or the method of the catalog search. The candidates checked are not listed.
- **L20, L43.** The existing plant-scope mechanism is not named. "HU" is never expanded.
- **L24, L26, L30.** The business owner and the approver of the reference output are not named.
- **L43.** For a document spanning several plants where the user has only partial access, it does not say whether to reject or filter.
- **L68, L75, L79, L83.** `runSapRoundTrips.js`, "TEST DECISION", the matrix citation format and the "safe write guards" are all project conventions the doc does not explain or link.

### 🟢 Nits

- L7: "existing freestyle Fiori app" becomes identifiable only at L65.
- L7/L16: the doc never says outright that ZMM_AF_017 is "the existing Adobe form".
- L16: the structure of `GT_FINAL` is not described.
- L41: "configured integration client" names no file.
- L52: what "MM navigation" means (a dashboard group or a route prefix) is not stated.
- L71: the MCP references are tooling notes, not instructions.
- Whole doc: the business purpose of a quarantine label is never explained.

## Questions the reader would ask

1. Who owns ABAP changes and transports? What is the authorization path?
2. Who gives a written go, how, and where is it recorded?
3. Which target system and client, and what access does the developer have?
4. Who is the business owner, and who approves the reference output?
5. Is browser printing confirmed? What can be built before that?
6. Does the key include the fiscal year?
7. What is P_TEXT for?
8. What is the rule for how many labels to print?
9. For a multi-plant document with partial access: reject or filter?
10. Which roles are allowed? Is a reprint audit needed?
11. Where are the plant-scope mechanism and the write guards?
12. Do the `/private/tmp` sources still exist? Where should evidence live?

## Cross-check with Stage 5

The repo answers most of these questions. The doc does not. Answers known from Stage 5:

| Question | Answer and source |
|---|---|
| Q2 (write gate) | `AGENTS.md`: written go per call, recorded in `WORKSTATUS.md` |
| Q3 | <SAP_DEV_CLIENT> |
| Q5 | Browser print is built |
| Q6 | Year is required |
| Q10 | Roles WarehouseClerk, WarehouseManager, Admin |
| Q11 | Plant scope at `QuarantineLabelAdapter.js:72-80`; write guards `test/e2e/support/writeGuard.js`, `liveWriteGate.js` |
| Q12 | `docs/evidence/2026-10-26/zquaran/` |
| Q1 (ABAP owner) | The wrapper `Z_MM_QUAR_LABEL_PDF` was created as `$TMP` in DEV (archive:150) |

Sources for the decisions: archive:2488 and `zquaran-pdf-wrapper.md:14-19`.

These remain **UNKNOWN**: Q4 (owner and approver), Q7 (meaning of P_TEXT), Q8 (label-count rule), Q9 (partial plant access) and who owns transports.

This confirms the Stage 5 recommendation: archive the doc with a banner that points to the documents that hold the decisions, rather than rewriting it.

**Not checked:** the reviewer was told to read only the target, so it verified no repo claims.
