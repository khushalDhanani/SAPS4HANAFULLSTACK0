# ZQUAR quarantine label at 4 x 6 in

> **Status (2026-12-18):** **CLOSED (`H8` / `N6`).** Documentation aligned with `ZquarLabelLayout.js`, `ZquarLabelPdf.js`, `ZquarLabelRows.js`, and `QuarantineLabels.controller.js`; SAP `LTAP-NLENR` length (`10` chars max across `143,174` rows) and physical 100% print + barcode scanner test confirmed working.

## User decisions (quoted)

| Decision | User's words |
| --- | --- |
| Size | "Size will be my", "I want to change this size 4*6" (4 x 6 in = 288 x 432 pt) |
| Barcode | "Increase size of barcode" |
| Long values | "every detail must print in full" (2026-10-27) |
| Data source & DPI | "Phase B: use option 2 (CAP read-only table reads, already committed). Map the new label fields to it, add the print/download action, printer dpi stays 203." |

## Files

| Part | File |
| --- | --- |
| Layout (sizes, DPI, variants, fitting, barcode, draw list) | `app/fiori-app/webapp/modules/wm/quarantine-label/util/ZquarLabelLayout.js` |
| PDF & SVG print document (jsPDF / `@page` pt, one label per page) | `app/fiori-app/webapp/modules/wm/quarantine-label/util/ZquarLabelPdf.js` |
| CAP row → label field mapping | `app/fiori-app/webapp/modules/wm/quarantine-label/util/ZquarLabelRows.js` |
| Corporate logo vector paths | `app/fiori-app/webapp/modules/wm/quarantine-label/util/AetherLogo.js` |
| Screen controller (sets default `variant: "vertical"`) | `app/fiori-app/webapp/modules/wm/quarantine-label/controller/QuarantineLabels.controller.js` |
| Code 128 subset B on request (HU default unchanged) | `app/fiori-app/webapp/modules/wm/handling-unit/util/Barcode.js` |
| Static texts and captions | i18n `zq*` in `i18n.properties` / `i18n_en.properties` |
| Unit tests | `test/unit/wm/zquarLabel.test.js`, `zquarLabelVertical.test.js`, `zquarLabelBarcode.test.js`, `zquarLabelDataMapping.test.js` |

## Layout variants (`ZquarLabelLayout.js`)

- **`vertical` (`DEFAULT_VARIANT = "vertical"`, used by `QuarantineLabels.controller.js`):**
  - **Page:** `288 x 432 pt` (`4 x 6 in`), MediaBox `[0 0 288 432]`, `/PrintScaling /None`, safe edge margin `4 mm + 2 CSS px` (`EXTRA_EDGE_PT = 1.5 pt`).
  - **Left vertical strip:** rotated 90° counter-clockwise (`hScale = 1`, scaled down only if needed to fit strip length), showing `QUARANTINE` (`14 pt` bold) and form/SOP number (`9 pt`), separated by a vertical rule (`x = 36.7 pt` snapped, `y = 0..rowsEndV`) and a horizontal title rule (`y = 34 pt + EXTRA_EDGE_PT`).
  - **Header:** centred company title (`16 pt` bold) to the right of the vertical rule.
  - **14 field rows** (one field per row, `caption: 9 pt bold`, `value: 10 pt`, aligned colons `colonX` / `valueX`, 5% opacity hairlines between rows):
    1. `materialName` (2 lines)
    2. `itemCode` (leading zeros stripped on numeric codes, up to last 10 digits)
    3. `grnNo`
    4. `grnDate`
    5. `inwNo`
    6. `qtyReceived`
    7. `containerNo` (`OF` formatted as `of`)
    8. `manufacturer` (2 lines)
    9. `supplier` (2 lines)
    10. `batchNo`
    11. `mfgDate`
    12. `expiryDate` (caption replaced with `Retest Date` when a retest date is used)
    13. `netWeight`
    14. `preparedBy`
  - **Bottom area:**
    - **Left:** Code 128 B barcode (`barH = 84 pt`, available bar width `166 pt` from `pX` to `pX + 166`) and human-readable text (`13 pt` centred under bars).
    - **Right:** `AetherLogo` vector mark (no border).
- **`top` (fallback in `ZquarLabelLayout.layout()` when `opts.variant` is omitted):**
  - Centred title (`16 pt` bold), hairline, `QUARANTINE` (`18 pt` bold) + form number (`9 pt`), hairline, the same 14 field rows, and a full-width centred barcode (`barH = 100 pt`, available width `W - 2 * edge` ≈ `262.3 pt`).

## Rules and limits (`ZquarLabelLayout.js`)

- **Long values (never truncated with `"…"`):** `fitText` wraps within the row's initial line allowance (`2` for `materialName`, `manufacturer`, `supplier`; `1` for others), then shrinks font size in `0.5 pt` steps down to `MIN_PT = 9`, then wraps onto additional lines (up to `MAX_LINES = 40`). Empty values render as `-`. If the label still cannot hold all text (`r.truncated` or `pitch < minSlot(valPt)`), `placeFields` throws `labelTooFull` and refuses the label — text is never cut.
- **Barcode width (`barcodeGeometry`):** Code 128 B with `10`-module quiet zones and a whole-dot module width: target `0.5 mm` (`4 dots` at `203 dpi`), else the largest whole-dot module that fits, never below `0.375 mm` (`3 dots` at `203 dpi`). Never squeezed or scaled. If even `0.375 mm` does not fit, it throws `barcodeTooLong` and stops the whole PDF with `"Label n: the storage unit is too long…"`.
  - **In the default `vertical` layout at `203 dpi`:** `166 pt` of bar width fits up to **10 characters** at `0.375 mm` (`3 dots`); **11+ characters** are refused with `barcodeTooLong`.
  - **In the `top` layout:** `262.3 pt` of bar width fits longer values (and `300 dpi` at `6 dots` fits 10 characters).
- **Pages:** one page per container row (`n of total`).

## Verification (`H8` / `N6` — closed 2026-12-18)

- **Production storage-unit length (`N6`, verified 2026-12-18):** READ-ONLY `RFC_READ_TABLE` on `LTAP` (`NLENR <> ''`, `143,174` rows) confirmed all `143,174` rows are `20` chars zero-padded and **`10` chars after `withoutLeadingZeros`** (`maxLen: 10`, `over10: 0`). No `vertical` layout width change is needed.
- **Physical print & scan (`H8` / `N6`, confirmed 2026-12-18):** Owner confirmed physical print at `100%` scale on `203 dpi` label stock scans cleanly with a real barcode scanner.
- **Baseline offset (`ASCENT = 0.79`):** Measured from the original sample's title, GRN No., and barcode text.

## Phase B — data source and screen action

- Rows come from `QuarantineLabelService.labelRows` (read-only `RFC_READ_TABLE`, one row per container).
- `ZquarLabelRows.toLabels` maps them to label fields in `app/fiori-app/webapp/modules/wm/quarantine-label/util/ZquarLabelRows.js`.

| Label field | Source (CAP row ← SAP) | Format on the label | Evidence / decision |
| --- | --- | --- | --- |
| Material Name | `MaterialDescription` ← `MAKT-MAKTX` | as is | INFERRED, confirmed: "Yes, use them" |
| Item Code | `Material` ← `MSEG-MATNR` | numeric leading zeros stripped, up to 10 digits | `ZquarLabelLayout.formatMaterialCode` |
| GRN No. | `MaterialDocument` ← `MSEG-MBLNR` | `9999999999` | shape matches `MBLNR` CHAR 10; confirmed |
| GRN Date | `PostingDate` ← `MSEG-BUDAT_MKPF` | `DD/MM/YYYY` | day first measured |
| INW. Batch No | `InwardNo` / `Text` ← screen "Label Text" input, else `MKPF` `XBLNR`/`LE_VBELN`/`FRBNR`/`BKTXT`, then `MSEG-VBELN_IM` | as typed, or SAP fallback | user decision 2026-12-15 |
| Qty. Received | `PostedQuantity` ← `MSEG-MENGE` (2 decimals) + `" "` + `MEINS` | `999.99 UoM` | matches `QTY_R` |
| Container No | `Container` ← `"n OF total"` | `n of total` | `ZquarLabelLayout.formatContainerNo` |
| Manufacturer | `BatchCharacteristics` ← `AUSP` `818` + `828` | as is | user: "Batch characteristics" (meaning of 818/828 not verified) |
| Supplier | `SupplierName` ← `BUT000-NAME_ORG1` | as is | INFERRED, confirmed |
| Batch No | `SupplierBatch` ← `MCH1-LICHA` | as is | user: "Supplier batch (LICHA)" |
| Mfg. Date | `ManufacturingDate` ← `MSEG-HSDAT` | `DD/MM/YYYY` | INFERRED, confirmed |
| Expiry / Retest Date | `DateValue` ← `AUSP` `9999999400` (or `820` retest) | `DD/MM/YYYY` | retest date replaces caption with `Retest Date` |
| Net Weight | `ContainerQuantity` ← `LTAP-VSOLM` (2 decimals half up) + `" "` + `MEINS` | `999.99 UoM` | `ZquarLabelRows.js` |
| Prepared by | `PreparedBy` ← `MKPF-USNAM`, else signed-in user | as is | user decision 2026-12-15 |
| Barcode + number | `StorageUnit` ← `LTAP-NLENR`, leading zeros removed if numeric | Code 128 B | `ZquarLabelRows.js` |

**Screen:**
- **"4x6 Labels"** draws this label (`variant: "vertical"`, `203 dpi`); **"Preview Labels"** (SAP PDF) is gated off by default (`QUAR_LABEL_SAP_PDF_ENABLED`).
- **Failed reads:** if `MKPF` or `QALS` cannot be read, the label is still drawn and the screen names the document and affected fields. Printing from the list asks first.
- **Warehouse and plant filter (`LTAP`):** `QuarantineLabelDataReader` drops `LTAP` rows whose `LGNUM` does not match `MSEG.LGNUM` (when present) or whose `WERKS` is outside the caller's authorized plants, emitting `LTAP_ROWS_FILTERED` in `Warnings` so the screen warns the user before printing that `"n of total"` excludes out-of-scope rows.
