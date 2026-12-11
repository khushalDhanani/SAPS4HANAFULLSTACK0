# SAPUI5 & Full-Stack Engineering Standards

This document defines the mandatory UI and integration standards for all SAP Fiori / SAPUI5 screens, dialogs, and CAP services in this repository.

## 1. SAPUI5 Form & Value Help / Suggestion Standard

Every form or dialog input field that represents an **SAP code, key, or master/config value** (for example: Order Type, Notification, Plant, Work Center, Equipment, Functional Location, Material, Storage Location, Unit of Measure, Control Key, Item Category, Priority, Vendor, Customer, Sales Org) **MUST** provide:

1. **Value Help (`showValueHelp="true"`):**
   - Opens a searchable `sap.m.SelectDialog` (`valueHelpRequest`) showing `code` (`title`) and `name` (`description`).
2. **Live Typeahead Suggestions (`showSuggestion="true"`):**
   - Binds `suggestionItems` (`<core:ListItem key="{...}" text="{...}" additionalText="{...}" />`) with `startSuggestion="0"` (for small/static lists) or `startSuggestion="1"` + debounced `suggest` handler + `filterSuggests="false"` (for live SAP searches).
3. **Auto-Fill & Cross-Field Filtering:**
   - Selecting a Plant must filter dependent value helps (Work Center, Storage Location, Equipment, Functional Location, and `T399X` Order Types).
   - Selecting a reference document (e.g., IW21 Notification) or Equipment must auto-fill known header fields (Description, Plant, Technical Object, Priority).
4. **No Bare Code Inputs:**
   - Never leave an SAP code/key field as a plain text `<Input>` without value help and suggestions.

## 2. Object Page Layout Standard

- Use `sap.uxap.ObjectPageLayout` with `ObjectPageDynamicHeaderTitle` (Breadcrumbs, Title + `ObjectStatus`, Back/Refresh actions) and `headerContent` summary attributes.
- Keep **Operations**, **Components**, and **Partners** as **separate `ObjectPageSection`s** so each appears in the Object Page anchor bar with its own item count and toolbar actions.
