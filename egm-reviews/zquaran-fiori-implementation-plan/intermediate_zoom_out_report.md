# Stage 8: Intermediate Zoom Out Review

**Target:** `docs/zquaran-fiori-implementation-plan.md` (lines 1..93; unchanged since Stage 5)
**Date:** 2026-12-11
**Reviewer:** `egm-zoom-out`, using the `zoom-out-standard`, in a fresh context.
- **It read:** the reports from Stages 5–7 of this doc and Stage 8 of doc 5; `zquaran-pdf-wrapper.md`, `z_mm_quar_label.fugr.abap`, the quarantine adapter, reader, utils, service, view and preview manager; `permissions.json`, `docker-compose.yml`, `.env.docker.example`, `WORKSTATUS.md` and the archive.
- **Checked again by the main session:**
  - `QuarantineLabels.view.xml:20,24,28`: Enter (`submit`) in each input also calls `.onPreview`.
  - `zquaran-pdf-wrapper.md:81-83`: the gate is "until TFDIR shows … remote-enabled".
  - Archive `:138`: "ZQUAR 4 x 6 from the SAP Adobe form (2026-10-27 10:55 IST)".
  - Archive `:136`: the browser print work at 11:24.

## Verdict

**Archive the plan. The doc fix list is too big. D-R2 is the one finding that matters now.**

Stages 5–7 grew the fix list into an eight-part doc programme. Most of it documents a route question you can answer in one sentence.

D-R2 is the only finding that affects live behaviour. Its root cause is in the wrapper doc's gate design (`zquaran-pdf-wrapper.md:81-83`): TFDIR showing the module as "remote-enabled" acts as the screen's on switch. So when the module was activated (gate 3), the proof render (gate 4) silently opened to every user.

## Smallest correct doc outcome (4 edits, needs your approval)

1. `git mv` the plan to `docs/archive/` and add a three-line banner:
   - superseded, built under `wm/`;
   - the current reference is `zquaran-pdf-wrapper.md`;
   - the label route is an open user decision.
2. In `zquaran-pdf-wrapper.md`:
   - correct the status at `:3-4` (active in <SAP_DEV_CLIENT> as `$TMP`, render not proven);
   - repoint the link at `:5`;
   - rewrite gate 5 at `:81-83` to match the D-R2 fix.
3. In `docs/e2e-coverage-matrix.md:58`, drop "not yet activated / 503".
4. Add one line to the wrapper status: "Open: label route (SAP form vs browser `labelRows`), user decision."

**Skip from Stage 7:**
- the Related docs table;
- the "Open decision" section that quotes both sides (it goes stale as soon as you answer);
- route banners on the two 4x6 docs;
- carrying five items into §6.

§6 step 4 already holds the reference-match and TSP01 rules. A user with partial plant access is already rejected with 403 (`QuarantineLabelAdapter.js:75-77`). Carry only two lines: "physical print at 100% plus scan is the acceptance test" and "reprint audit: open".

## D-R2: real, and probably wider than Stage 7 said

**Verified:**
- **The only gate is TFDIR.** `QuarantineLabelAdapter.js:29-47` allows the call once `FMODE === 'R'` and caches the result. `generate()` (`:103-114`) then calls `Z_MM_QUAR_LABEL_PDF` with no other switch.
- **The wrapper is active, but the render is not proven.** Archive `:150` records it active in `<SAP_CLIENT>` with the render NOT PROVEN, and says a proof run needs a separate written go. Archive `:5240` says the call was not exercised from the app for that reason, yet no code gate was added.
- **No later entry records a proof render, a TSP01/SP01 check or a go for Preview.** The live confirmations on 2026-10-27 (archive `:134,136`) all used the browser `labelRows` path.
- **Preview is reachable two ways:** the `qlPreview` button, and **Enter in any of the three inputs** (`view.xml:20,24,28` → `PreviewManager.js:94`). Hiding the button alone is not enough.
- **Who has access:** `wmLabels` is held by WarehouseClerk and WarehouseManager (`srv/auth/permissions.json:33`).

**Exposure beyond local dev: INFERRED.**
- <SELF_HOSTED_SERVER> (`<self-hosted-app-dir>`) serves real client-<SAP_DEV_CLIENT> users. `WORKSTATUS.md:354-357` records 281 users synced, and `.env.docker.example:26` has `S4_CLIENT=<SAP_DEV_CLIENT>`.
- `docker-compose.yml:54-66` mounts the RFC SDK only when it is present. Whether it is mounted on <SELF_HOSTED_SERVER> is **Not verified**.
- If it is mounted, any warehouse user there can trigger the unproven render today.

**Severity: 🔴, but not because of spool writes.**
- The wrapper sets `NODIALOG` and `GETPDF`, with no DEST and no COMMIT (`.fugr.abap:290-291,375-378`), so a spool record is unlikely. This is still **Not verified**.
- The real problems:
  - Users can get and print an unproven label that looks like the SAP label.
  - It breaks the project's rule of a written go for each render.

**Smallest safe fix (code, needs your approval):**
- Add a server-side switch to the `generateLabels` handler in `srv/wm/quarantine-label/service.js`. It answers 503 unless an environment flag is set, and the flag is off by default.
- That is one line plus one unit test. It covers both the button and the Enter key. The UI already shows the 503 message.

**Alternatives:**
- With your written go, run the one proof render with the TSP01/SP01 before/after check that `zquaran-pdf-wrapper.md:78-80` already defines.
- If the browser route wins, delete `generateLabels`.

## Stage 7 findings re-rated

| ID | Real? | Rating | Duplicates doc 5 (P1–P5)? |
|---|---|---|---|
| D-R1 different label | Yes, as input to the route decision | 🟡, folded into the decision | Mostly P3 and P5. **New:** MAKT is fixed to `E` (`QuarantineLabelUtils.js:14`), while F01 uses `sy-langu` (F01:32). This is 🟢 if users log on in English. D-R1 also **leaves out** the two real divergences, P1 (first `VBELN_IM`) and P2 (MCH1 matched on CHARG only). |
| D-R3 swallowed MKPF/QALS errors | Yes | 🟡, conditional on P3 | Duplicates P3. If the P3 fallback is removed, only the QALS case is left (🟢). |
| D-Y1 N+1 RFC calls | Yes | 🟢, premature | Duplicate |
| D-Y2 LTAP with no year or plant | Same as the report | 🟢, document only | Duplicates P4 |
| D-Y3 batch cap counts documents | Hypothetical | 🟢 | New |
| D-Y4 route A cannot print 4x6 | Yes | Part of the route A work list | Duplicate |
| D-Y5 double render | Yes | 🟢. The D-R2 switch removes it | New |
| D-Y6 4× memory copies | Yes | 🟢 / drop | New |
| D-Y7 three copies of F01 | Yes | Not a finding. It is the "middle path" option | Duplicate |

## Earlier findings corrected

- **Stage 7 D-R2, "`service.cds:4-5` still claims 503": wrong.** That file correctly says "until that function is active". Only `e2e-coverage-matrix.md:58` and wrapper `:81-83` are stale.
- **Stage 7 route table, route A "1:1 with F01": overstated.** The wrapper lists four deviations (`zquaran-pdf-wrapper.md:61-71`).
- **Stage 5 B2 / Stage 7 S-R1, "the docs disagree on the route": partly overstated.** The quotes are a time sequence:
  1. Option 2 was chosen for the data source (archive `:140,142`, 10:20–10:41).
  2. **At 10:55 the Adobe form became authoritative, with the browser renderer "kept as non-authoritative fallback"** (archive `:138`, matching `zmm_af_017_4x6-spec.md:10`).
  3. All later work and live use went into the browser path (archive `:134,136`, 11:24–12:17).

  So the real question is: **"Is the 10:55 decision (Adobe form authoritative) still true, given that you have been printing from the browser route?"**
- **Stage 6 blockers on L27/L28:** moot, because the doc is being archived and the repo holds the answers.
- **Stage 7 D-R1 as a Blocker:** too high (see the table above).

## Recommended order across all quarantine-label findings (docs 1, 5, 7)

1. **D-R2 now:** the server switch, off by default, or the proof render with your written go. This is needed whichever route wins, and it is the only live exposure.
2. **You decide the route,** framed as above. The options are:
   - A: SAP form;
   - B: browser, app-defined label;
   - middle path: browser renderer fed by an RFC-enabled `Z_MM_QUAR_LABEL_DATA`.
3. **Doc edits that do not depend on the route:**
   - archive this plan and `docs/label/zquar-4x6-design.md`;
   - correct the wrapper status, its link at `:5` and the gate 5 text;
   - fix matrix row 58.
4. **If the browser route wins:**
   - fix P1, then P2, each with its own approval;
   - decide P3 (this covers D-R1 and D-R3);
   - delete `generateLabels`, its tests, the Adobe path in the preview manager and the wrapper dependency;
   - make the doc 5 same-label fixes.
5. **If the Adobe route wins:**
   - run the proof render with TSP01 checks;
   - add the form copy and `IV_FORM`;
   - pass `resolveOutput`;
   - add a 100% print path;
   - delete `labelRows`, the reader and `ZquarLabel*`;
   - archive the same-label doc.
6. **Defer** D-Y1, D-Y3 and D-Y6. **Document** D-Y2.

## Not checked

- Whether <SELF_HOSTED_SERVER> has the RFC SDK mounted.
- The live FMODE value.
- Whether `FP_JOB_CLOSE` with GETPDF and no device writes TSP01 records.
- Which <SELF_HOSTED_SERVER> users hold WarehouseClerk or WarehouseManager.
- Users' logon language.
- Whether a GMP rule applies to quarantine labels.
