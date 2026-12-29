# SAPUI5 & Full-Stack Engineering Standards

This document defines the **mandatory project-wide** UI and integration standards for **every module** (`MM`, `SD`, `LE`, `WM`, `PM`, `Admin`) — all SAP Fiori / SAPUI5 screens, dialogs, CAP services, and S/4HANA adapters in this repository.

## 1. SAPUI5 Form & Value Help / Suggestion Standard

Every form or dialog input field that represents an **SAP code, key, or master/config value** (for example: Order Type, Notification, Plant, Work Center, Equipment, Functional Location, Material, Storage Location, Unit of Measure, Control Key, Item Category, Priority, Vendor, Customer, Sales Org) **MUST** provide:

1. **Value Help (`showValueHelp="true"`):**
   - Opens a searchable `sap.m.TableSelectDialog` (`valueHelpRequest`) with code and name columns; layout in Section 6.
2. **Live Typeahead Suggestions (`showSuggestion="true"`):**
   - Binds `suggestionItems` (`<core:ListItem key="{...}" text="{...}" additionalText="{...}" />`) with `startSuggestion="0"` (for small/static lists) or `startSuggestion="1"` + debounced `suggest` handler + `filterSuggests="false"` (for live SAP searches). Exception: "Plant Materials" in the "Add Component" dialog searches from 3 characters, because each search reads whole lists from SAP.
3. **Auto-Fill & Cross-Field Filtering:**
   - Selecting a Plant must filter dependent value helps (Work Center, Storage Location, Equipment, Functional Location, and `T399X` Order Types).
   - Selecting a reference document (e.g., IW21 Notification) or Equipment must auto-fill known header fields (Description, Plant, Technical Object, Priority).
4. **No Bare Code Inputs:**
   - Never leave an SAP code/key field as a plain text `<Input>` without value help and suggestions.

## 2. Object Page Layout Standard

- Use `sap.uxap.ObjectPageLayout` with `ObjectPageDynamicHeaderTitle` (Breadcrumbs, Title + `ObjectStatus`, Back/Refresh actions) and `headerContent` summary attributes.
- Keep **Operations** and **Components** as **separate `ObjectPageSection`s** so each appears in the Object Page anchor bar with its own item count and toolbar actions.

## 3. SAP Number & ID Display Standard (ALPHA Conversion)

- **Never display SAP internal zero-padded IDs in the UI or CAP API responses.** Numeric SAP identifiers (such as Order numbers `AUFNR`, Notification numbers `QMNUM`, Equipment `EQUNR`, Material `MATNR`, Cost Center `KOSTL`, and DMS Document Numbers `DOKNR`) **MUST** have leading zeros stripped before returning to Fiori (e.g., `0000000000000010000000007` → `10000000007`).
- **Zero-pad only at the SAP RFC/BAPI boundary:** Adapters (`srv/integration/s4hana/`) must apply SAP DDIC ALPHA padding (`padStart(<length>, '0')` when `/^\d+$/`, with the verified DDIC length of that field) internally right before calling SAP BAPIs/RFCs, and normalize the returned ID back to unpadded form on output.
- **Alphanumeric IDs** (e.g., `DWG-2026-001`, `TAG-PUM-001`) must be preserved as-is without stripping non-numeric prefixes.

## 4. Display Names Alongside SAP Codes in Forms

- **Never show a bare SAP code alone in a form.** Whenever an SAP code/key is selected, typed, or pre-filled (Plant, Equipment, Functional Location, Notification Type, Order Type, Priority, Work Center, Material, Cost Center, etc.), the form **MUST** display its verified SAP name/description (for example via an `<ObjectStatus state="Information">` below the `<Input>`, e.g., `1120 — Plant Name`, `10002347 — 011RT042`).
- **Shared way for forms:** `BaseController.codeName` reads the name of a typed, picked or pre-filled code from its value help. Call `initCodeNames()` in `onInit`; bind it to `description` of an `Input` in a form, or to a `Text` below the `Input` in a table row (see `CreatePurchaseOrder.view.xml`).
- **Pre-fill handoffs** (e.g., from Installed Equipment → Create Notification or Notification → Create Order) must carry both the SAP code and its display name/description so the target form shows the full context immediately.

## 4a. Names for Screen Readers

- Every input field, table, list and content image has a name. `test/unit/frontend/namesForScreenReaders.test.js` checks all views and fragments.
- UI5 names a field itself in a form, in a filter bar and in a table row (from the column header). Do not add `ariaLabelledBy` there: the name would be read twice.
- In a toolbar, connect the label with `labelFor`. For a field inside an `HBox` or `VBox` of a form or a table row, use `ariaLabelledBy` with a `core:InvisibleText`.
- UI5 takes the `Title` in a table's own `headerToolbar` as the table name. Otherwise use `ariaLabelledBy`.
- Set `initialFocus` on a dialog when its first field is read-only or its first button starts an action.

## 5. No Assumptions — Verify Every SAP Contract First

- The rules are in [AGENTS.md](../../AGENTS.md), "Evidence and uncertainty" and "SAP API Discovery". They also cover UI labels, SAP status texts and DMS object links: never guess or hardcode them.
- Never claim a flow works until it is verified end to end without hidden fallbacks.
- READ-ONLY sources to verify against: SAP `$metadata`, `RFC_GET_FUNCTION_INTERFACE`, or `RFC_READ_TABLE` (for example `TJ02T`/`TJ30T` for statuses, `T399X` for order-type scheduling, `TDWO` for DMS object links).

## 6. Value Help Dialog UX Standard (`sap.m.TableSelectDialog`)

- **Use `sap.m.TableSelectDialog` for every value help** (not `SelectDialog` / `StandardListItem`), so every dialog across all modules has the same readable multi-column layout.
- **Columns & Sizing:** Set `contentWidth="44rem"` (or `48rem` when 3–4 columns are shown), `busyIndicatorDelay="0"`, and separate columns for **Code/Number** (`ObjectIdentifier`), **Description** (`Text`), and **Context/Status** (e.g., `Plant`, `Installation Status` `ObjectStatus`), with `minScreenWidth="Tablet" demandPopin="true"` for responsive mobile/tablet popins.
- **Live Search & Selection:** Wire `search` to the backend OData search function (`query`) and `confirm` to auto-fill dependent form fields and display names (Section 4).
