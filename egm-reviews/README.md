# EGM document reviews

> The AI feature was removed on 2026-12-26; what these reviews say about an AI provider is history.

[`goldfish_review_report.md`](goldfish_review_report.md) is the current status of every finding. The stage reports in the folders are historical 2026-12-10/11 snapshots (with environment-specific SAP/host values redacted per Rule 6) and are not updated.

[`EGM_OPEN_FINDINGS_2026-12-15.md`](EGM_OPEN_FINDINGS_2026-12-15.md) holds the open findings of the 2026-12-15 review. Do not delete, move or archive it until every finding in it is closed (repository owner, 2026-12-15).

Rules for new reviews (repository owner, 2026-12-15; historical 2026-12-10/11 stage reports are grandfathered except for Rule 6 sanitization):

1. One final report per document. Stage reports are working notes; do not commit them.
2. One ID per finding, kept from the first stage to the last.
3. Name the commit of the document that was reviewed, because line numbers move.
4. Each finding has a severity (`Blocker`, `Major`, `Nit` or `Critical`, `High`, `Medium`, `Low`), a status (`open`, `fixed`, `declined`, `accepted risk`), an owner, and the fixing commit once fixed.
5. "Not checked" items are findings too: give them an owner and a next step.
6. No usernames, email addresses, SAP clients or other personal or system values (`AGENTS.md`, Security and environment rules).

## EGM Process & Glossary

- **EGM (Elephant-Goldfish Model):** Multi-stage review where fresh-context **Goldfish** reviewers audit a document without prior conversation bias, and the persistent **Elephant** context evaluates and resolves findings via `/egm:egm-resolve`.
- **Stage-to-File Mapping:**
  - `zoom_out_report.md` (**Stage 5**): High-altitude YAGNI & simplicity audit (`A*` / `B*` IDs).
  - `comprehension_report.md` (**Stage 6**): Naive-reader comprehension audit (`C*` IDs).
  - `critic_report.md` (**Stage 7**): Design, structural, and copy-edit audit (`design-1-*`, `structural-1-*`, `style-1-*`, `D-*`, `S-*` IDs).
  - `intermediate_zoom_out_report.md` (**Stage 8**): Triage into essential vs over-engineering (`Z*`, `F*`, `P*` IDs).
  - `implementation_readiness_report.md` (**Stage 9**): Execution-readiness audit for implementation plans/runbooks (`B*`, `M*`, `R*` IDs; skipped on non-implementation docs 1–3).
  - *(Stages 1–4 are pre-review intake/drafting in chat and are not stored as stage files.)*
- **`/egm:egm-resolve` Dispositions:** `PROPOSE FIX` (valid finding, edit applied), `CONTEST` (disputed with codebase evidence), `ESCALATE` (needs user/owner decision), `DECLINE` (nit or out-of-scope).
- **SAP Shorthand:** `MKPF`/`QALS` (material document header / inspection lot), `LTAP` (WM transfer order item), `LGNUM` (warehouse number), `MATDOC` (S/4HANA material document table), `AUSP` (batch classification values), `ZIN` (custom sales inquiry type), `IV_FORM` (ABAP form name parameter), `PFCG`/`XSUAA` (SAP role authorization / BTP auth service).
