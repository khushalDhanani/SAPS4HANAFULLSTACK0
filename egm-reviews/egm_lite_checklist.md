# Checklist: check every app screen in a real browser

**Goal:** find what does not work for a real user with real SAP data. This round looks and records. It fixes nothing.

**Why:** since `6d46936d` (2026-12-03) the app reads SAP only with a personal SAP sign-in
([SapRequestContext.js:113](../srv/integration/s4hana/SapRequestContext.js)). Test users have none, so the automatic
browser tests cannot see real data. Their last recorded full run is of 2026-11-14.

**Where:** the app on the server (version `01edcf96`), in the owner's Chrome, signed in by the owner.

**Baseline:** commit `ab0043ef`, started 2026-12-28 14:57 IST; the only change in the working tree was this file.

## Safety rules

- READ-ONLY. No SAP write, no change to roles, users, settings or stored data.
- Forms are opened and filled in only as far as value helps need it, then left with "Cancel" or "Back".
- Check of required fields: only by reading the form. The final button is never pressed, not even on an empty form.
- **Never press:**
  - Create, Save, Submit, Post or Confirm at the end of any form
  - Release, Schedule, TECO, Set In Process, Complete, Approve or Reject (orders, notifications, drawings, invoices)
  - Cancel Invoice, Create Billing Document
  - Pack, Unpack, Delete (handling units); Upload (drawings)
  - Lock, Unlock (one or many users); changes in the notification settings
  - Sync, Assign, Revoke, Grant, Link, Unlink, Reconcile or Remove (roles and rights)
- Labels: the preview on the screen is allowed, printing is not. The print window would also block the browser.
- If it is unclear what a button does, its code is read first. If it stays unclear, it is not pressed.
- Password, certificate warning and sign-in stay with the owner. If the session ends, the check stops and asks.
- Pictures show business data. They stay outside the repository. The report holds no customer names, user names,
  addresses or SAP client.

## What is checked on every screen

1. It opens, from the menu and by its direct address, and stops loading. The time is noted if it exceeds 5 seconds.
2. Real data appears. The count shown fits the list.
3. Search, every filter, sorting, "load more" and refresh give the expected rows. Clearing them restores the list.
4. The first row opens its detail page, and "Back" returns to the list.
5. Codes have their names beside them, numbers have no leading zeros, and dates and amounts are readable
   ([STANDARD.md](../docs/architecture/STANDARD.md), sections 1, 3, 4 and 6).
6. Every value help opens, finds an entry by search and fills in code and name.
7. No failed request, no console error, no wrong or misleading text, nothing cut off at the normal window width and at
   1,024 pixels.

## Tasks

A tick means the screen was checked. Parts left out are named in
[BROWSER_CHECK_2026-12-28.md](BROWSER_CHECK_2026-12-28.md).

### Preparation

- [x] Record the starting commit and the working tree in this file; confirm the server version (read-only).
- [x] The owner signs in; the owner names the functions already seen failing. Those are checked first.

### Start and administration

- [ ] `login`: page and texts only, before the sign-in (not checked: needs a sign-out)
- [x] `default`, `dashboard`: tiles, figures and every tile's target
- [x] `dashboard` › User Master and Sub-User Master: list, search, filters, detail pane, export button present
- [x] `dashboard` › SAP Logs: list, filters, detail
- [ ] `roleRights`: all seven tabs, display only (not checked: the signed-in user lacks the role)

### Purchasing

- [x] `purchaseOrders`, `purchaseOrderDetail`
- [x] `createPurchaseOrder`: form and value helps

### Sales

- [x] `salesInquiries`, `salesInquiryDetail`
- [x] `createSalesInquiry`: form and value helps
- [x] `salesOrders`: also the "Create Delivery" dialog, closed with "Cancel"
- [x] `createSalesOrder`: form and value helps
- [x] `customerInvoices`: also the cancel dialog, closed without confirming
- [x] `customerReturns`, including the items dialog
- [x] `createCustomerReturn`: form and value helps

### Delivery

- [x] `ordersDueForDelivery`: the parts not checked on 2026-12-28: other tabs, shipping point filter, search, billing
      panel (display of one delivery), "Create Delivery" dialog

### Warehouse

- [x] `wmHandlingUnits`, `wmHandlingUnitDetail`: also the QR code dialog and the label preview
- [x] `wmPackingInstructions`, `wmPackingInstructionDetail`: also the create dialog
- [x] `wmQuarantineLabels`: list and preview
- [x] `wmMibLabel`: list and preview

### Maintenance

- [x] `maintenanceOrders`: list and filter dialog
- [x] `maintenanceOrderDetail`: operations, components, drawings and partners; the add dialogs, closed with "Cancel"
- [x] `createMaintenanceOrder`: form and value helps
- [x] `maintenanceNotifications`: list, filter dialog, detail dialog
- [x] `createMaintenanceNotification`: form and value helps
- [x] `installedEquipment`: list and filter dialog

### Afterwards

- [x] Read the server log for the time of the check (read-only) and match its errors to the screens.
- [x] For every fault: find the place in the code. State the cause as confirmed or as assumed.
- [x] Write the report `egm-reviews/BROWSER_CHECK_2026-12-28.md` (new file). One row per screen: works,
      faulty or not checked. One ID per fault with severity, steps, expected and actual result, cause, status and owner.
      Follow [README.md](README.md).
- [x] Record the check in [WORKSTATUS.md](../WORKSTATUS.md); run the document and hygiene tests.
- [x] Close every browser tab opened for the check.

A screen counts as "works" only if all seven points were checked. Anything skipped is named with the reason.

## Left out on purpose

- Fixing faults. The owner decides after the report; fixes get their own checklist.
- The three delivery page faults of 2026-12-28 (plant text, missing names, cut-off button): fixed in `8ec18c6f`, not
  deployed yet.
- The findings in [EGM_OPEN_FINDINGS_2026-12-15.md](EGM_OPEN_FINDINGS_2026-12-15.md) are not checked again.

## Open risks

- `[⏳ ACK]` **Saving is not proven.** Creating, releasing and changing need a real SAP write. Each one needs the owner's
  written "go" with system and data. Planned: a separate round after the report.
- `[⏳ ACK]` **Only one user's rights are seen.** Faults for users with fewer rights stay hidden. Planned: the owner decides
  after the report whether such a user signs in for a second round.
- `[⚠️ UNVERIFIED]` **Screens without data.** If SAP has no suitable rows for a screen, its detail page cannot be checked.
  It is then reported as "not checked".
- `[⚠️ UNVERIFIED]` **Phones.** Not part of this round; it is unknown whether users work on phones.

---

### 🔍 Assumption Lifecycle Legend:

- `[⚠️ UNVERIFIED]`: Siloed external contract. Requires indisputable evidence to verify.
- `[⏳ ACK]`: Acknowledged assumption. Factual evidence unavailable; risk accepted and opaque-box empirical test strictly
  scheduled.
