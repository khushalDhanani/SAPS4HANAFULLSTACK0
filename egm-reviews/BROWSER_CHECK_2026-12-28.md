# Browser check of every app screen, 2026-12-28

READ-ONLY check in the owner's Chrome with the owner's own sign-in, 14:57 to 15:28 IST. Server version `01edcf96`;
code references are to commit `ab0043ef`. Nothing was created, changed, printed or downloaded in SAP or in the app.
Plan and safety rules: [egm_lite_checklist.md](egm_lite_checklist.md).

**Result:** 26 of the 28 screens open and show real data. Two were not checked (`login`, `roleRights`). No screen passed all
seven points of the checklist, so none is marked "works". 27 faults were found: 7 High, 11 Medium, 9 Low.

Cause: **confirmed** = seen in the code or proven in the browser; **assumed** = likely, not proven.
BC-01 to BC-04 are **fixed and deployed (`c26d5fd1`, 2026-12-28 15:58 IST)**; tried on the server the same day without saving, they work.
BC-06 and BC-07 are **fixed in the code (2026-12-28 16:10 IST); on `stable`, not deployed**; the server still shows them.
BC-05, BC-09, BC-11 and BC-16 are **fixed in the code (2026-12-28 16:21 IST); on `stable`, not deployed**. BC-10 (invoice search) and BC-13 (status filter) were fixed in part at that time.
BC-08, BC-14, BC-21, BC-22, BC-25 and BC-27 are **fixed in the code (2026-12-28 16:31 IST); on `stable`, not deployed**.
BC-18, BC-19 and BC-20 are **fixed in the code (2026-12-28 16:42 IST); on `stable`, not deployed**. BC-24 is fixed in part; the sample plants stay visible. BC-26 could not be reproduced at 1,440 pixels and stays open.
BC-23 is **fixed in the code (2026-12-28 16:52 IST); on `stable`, not deployed**, BC-17 in part. The slow customer defaults could not be reproduced; measure them on the server again.
BC-15 is **fixed in the code (2026-12-28 17:07 IST); on `stable`, not deployed**.
The rest of BC-10 and BC-13 is **fixed in the code (2026-12-28 17:17 IST); on `stable`, not deployed**.
All fixes named above are **deployed since 2026-12-28 17:33 IST (`fbc0a5f8`)**; the second check below (2026-12-28 17:44) tried them there.
Every other finding has the status `open`. Owner of all fixes: repository owner, unless the row names someone else.

## Second check on the server, 2026-12-28 17:44 IST

READ-ONLY, version `fbc0a5f8`, owner's Chrome and sign-in, window 1,920 pixels wide. Nothing was saved.

| Faults | Result on the server |
| --- | --- |
| BC-06, 08, 10, 11, 13, 14, 15, 18, 20, 21, 22, 25, 27 | Work in the steps tried. BC-08 finds the right orders, but slowly: see BC-29 |
| BC-17 | Works: customer defaults 0.3 to 0.5 s (was 5.6 s), audit log 2.6 s (was 6.6 s), handling unit detail under 0.5 s for each of its three reads |
| BC-19, 23, 24 | Work where seen: inquiry header, purchase order, tax codes, Customer Group 2, user type. Not opened: inquiry items, notification detail, labels |
| BC-05, 07, 09, 16 | Not tried: no label was requested, the window was not narrowed, the system log held only 350 entries |
| BC-26 | Now reproduced: after a page change the keyboard focus lands on the menu entry "Overview", and its label covers the page title |
| BC-12 | Open as before (SAP Basis or ABAP) |

New faults. BC-28 and BC-29 are **fixed in the code (2026-12-28 17:51 IST); on `stable`, not deployed**:
BC-26, BC-30 and BC-31 are **fixed in the code (2026-12-29 09:28 IST); committed on `stable`, not deployed**. The cause of BC-31 is found: the field is
prefilled and has the focus, so UI5 opens its list when the entries arrive. The sales order form had the same fault.
Rest of BC-26: the empty cell between the dashboard tiles is **fixed in the code (2026-12-29 10:01 IST); committed on `stable`, not deployed**. Subtitles are not cut off on the dashboard at 1,280 to 1,920 pixels; the cut-off subtitles on list screens and phones are **fixed in the code (2026-12-29 10:12 IST); committed on `stable`, not deployed**.

| ID | Severity | Screen | Actual | Cause |
| --- | --- | --- | --- | --- |
| BC-28 | High | Customer returns | The tile "Net Value INR" shows 114; the true value is 114,343,901.19. "Net Value USD" shows 876 instead of 876,144.45 | Confirmed: UI5 cuts the number after four characters (`CustomerReturns.view.xml:63`, no `truncateValueTo`) |
| BC-29 | High | Sales orders; purchase orders and inquiries in a milder form | Searching for a customer name takes 13.6 to 18.3 s (purchase orders 7.9 s, inquiries 2.8 s) | Confirmed: `liveChange` sends one request for each typed letter, and one batch runs them one after the other. The server log shows 25 and 15 requests for one search |
| BC-30 | Low | Sales orders, purchase orders, inquiries | After a search the tile "Total" shows the number found, the tiles beside it still show all | Seen; the code was not read |
| BC-31 | Low | Create purchase order | Once in three openings the suggestion list of "Type" was open and covered the fields below | Seen once; cause not known |

## Third check on the server, 2026-12-29 10:54 IST

READ-ONLY, version `9f5c1f68`, owner's Chrome and sign-in, window 1,920 pixels wide. Nothing was saved. Clicks were sent by script to the
real rows. This covers the clicks and most direct addresses of NC-4; sorting stays open.

| Step | Result on the server |
| --- | --- |
| List, detail, "Back" | Inquiries, maintenance orders, handling units, packing instructions: the right document opens in 2.1 to 2.8 s; "Back" shows the same list at the same place |
| Dialogs | Notification detail and return items open; browser Back closes the notification dialog |
| Search, then detail and "Back" | Inquiries and maintenance orders keep the search. The purchase order search finds full and partial numbers |
| Address of a document that does not exist | Handling units: clear message. The others are faulty, see below |
| Unknown address | Leads to the dashboard, without a message |

New faults. All three are **fixed in the code (2026-12-29 11:02 IST); committed on `stable`, not deployed**:

| ID | Severity | Screen | Actual | Cause |
| --- | --- | --- | --- | --- |
| BC-32 | High | Purchase order detail | A number that does not exist opens an empty page with "Complete" and "Release Completed (Approved)", without a message | Confirmed: the server answers 200 with an empty purchase order; the page's "not found" message only appears when there is no answer (`PurchaseOrderDetail.controller.js:116`) |
| BC-33 | Low | Maintenance order and packing instruction detail | The message is technical: "Resource not found for segment 'MaintenanceOrderType'", or the SAP address of the request | Confirmed: the 404 answer of SAP is passed on; the clear text in both adapters is only used for an empty answer (`MaintenanceOrderAdapter.js:616`, `PackingInstructionAdapter.js:132`) |
| BC-34 | Low | Inquiry detail | Besides the correct "not found" dialog the page says "Line items service is currently unavailable" | Seen; the text is the default in `SalesInquiryDetail.view.xml:204` |

## Fourth check on the server, 2026-12-29 11:09 IST

READ-ONLY, version `9f5c1f68`, owner's Chrome and sign-in. Nothing was saved, locked or exported. This closes the sorting part of NC-4.

| Step | Result on the server |
| --- | --- |
| Filter window, maintenance orders | Plant, order type, work center, priority, and type with priority: every row shown fits, in 1.4 to 2.7 s; an unknown plant gives an empty list |
| Filter window, notifications and installed equipment | Priority and plant: every row shown fits; "Clear Filters" brings all rows back |
| User list | All seven columns sort in both directions (283 users); search, "no match" text and clearing work |
| Dark theme `sap_fiori_3_dark` | Texts on 18 screens have enough contrast (at least 3 to 1); the logo does not |

Only the purchase orders and the user list offer sorting. New fault, **fixed in the code (2026-12-29 11:09 IST); committed on `stable`, not deployed**:

| ID | Severity | Screen | Actual | Cause |
| --- | --- | --- | --- | --- |
| BC-35 | Low | Header, both dark themes | The logo is black on dark and cannot be read | Confirmed: the field behind the logo takes the theme's colour (`style.css:38`) |

## Fifth check on the server, 2026-12-29 11:29 IST

READ-ONLY, release `44d3c001`, owner's Chrome and sign-in. Nothing was saved. BC-32 and BC-33 are fixed on the server; of BC-34 one small rest is left.

| Step | Result on the server |
| --- | --- |
| Unknown purchase order | "Purchase Order not found.", then away from the empty page; no "Approved" |
| Unknown maintenance order, unknown packing instruction | One clear "not found" message without technical text |
| Unknown inquiry, opened after a real one | One message; the data of the earlier inquiry is gone |
| Real purchase order and real inquiry | Open as before, the order with its release status |
| Leave question on the sales order form | "Cancel" keeps the input and the menu marks the open page again; "OK" leaves |

New, **fixed in the code (2026-12-29 11:30 IST); committed on `stable`, not deployed**:

| ID | Severity | Screen | Actual | Cause |
| --- | --- | --- | --- | --- |
| BC-36 | Low | Inquiry detail | An inquiry that does not exist shows the label "Open" beside the title | Confirmed: every status except B and C becomes "Open", also a missing one (`SalesInquiryDetail.view.xml:41`) |
| BC-37 | Medium | Maintenance order detail | SAP saved a release, schedule or completion, but the order could not be read back: the page keeps the old status and offers the button again. The text says so only in a short toast and a strip further down | Confirmed with simulated answers: `_runLifecycleAction` in `MaintenanceOrderDetail.controller.js` does not read the order again; cost center, operation and component do. Fixed in the code on 2026-12-29, on the server since release `d85c7b6a` |
| BC-38 | Low | Maintenance order detail | A completed (TECO) or closed order still offers "Add operation" and "Add component" | Confirmed with simulated answers: the four buttons in the header check the status, these two do not. What SAP answers to such a request: Not verified. Fixed in the code on 2026-12-29, on the server since release `d85c7b6a` |
| BC-39 | Medium | Notification list | SAP gives no clear answer to "Set in process" or "Complete" (no answer in time, connection lost): the page keeps the old status and shows the reason only in a short toast and a strip | Confirmed with simulated answers: `_runNotifLifecycleByNumber` treats every failure as a refusal. Fixed in the code on 2026-12-29, on the server since release `d85c7b6a` |
| BC-40 | High | Create notification | After a notification was created the form stays filled and "Create" is active. Opening the page again and pressing it once creates a second notification. The same after "NOT confirmed" | Confirmed with simulated answers: two requests with two different keys, so the server cannot recognise the second. Fixed in the code on 2026-12-29, on the server since release `d85c7b6a` |
| BC-41 | High | Create notification | Connection lost on create, then "Create notification" on another equipment: the form keeps the old key, the server answers with the first notification as if it were the new one, and the second is never created | Confirmed with simulated answers (two requests, one key) and on the server code with a simulated SAP. Older than BC-40, also in release `d85c7b6a`. Fixed in the code on 2026-12-29, not on the server yet |
| BC-42 | Low | Create notification, create maintenance order | SAP answers late, after the next form was started: the answer leaves the page or turns Create off for the new input. Names beside the codes stay or come back after Reset | Confirmed with simulated answers. Fixed in the code on 2026-12-29, not on the server yet |

## Eighth check on the server, 2026-12-29 15:13 IST

READ-ONLY, release `3e10f310`, owner's Chrome and sign-in, plant 1120. Add, Release and TECO were not pressed. The server log shows no error
and no write request to SAP.

| Step | Result on the server |
| --- | --- |
| Order `4000058196`, created | Release shown; "Add Component" disabled with "Release the order first"; "Add Operation" enabled |
| Order `4000058197`, released | "Add Component" enabled, no reason text, no Release button |
| Order `4000056428`, technically completed | No Release, no "Add Operation", no "Add Component" |
| Order `4000052375`, completed and locked | "Locked" in red, no change buttons, no lone reason text |
| Partners | Gone on all four orders |
| Material search, "Plant Materials" (default) | Empty 1.2 s, "bearing" 2.5 s, `8000004122` 1.4 s, "pipe" while typing 1.1 s; no search after two letters |
| Material search, "Order & BOM" | The two components of the order, 1.6 s |
| Value help without a plant | "Select a plant first", no search; the red field clears after the plant is typed |

Open: one click on "Order & BOM" right after the plant was typed had no effect; the search still used "Plant Materials". Two repeats of the
same steps worked, so the cause is unknown.

## Seventh check on the server, 2026-12-29 12:36 IST

READ-ONLY, release `d85c7b6a`, owner's Chrome and sign-in. Nothing was saved. BC-38 and BC-40 are fixed on the server. The code of BC-37 and
BC-39 is there; an unclear SAP answer was not provoked. The field lengths of the create forms work too (checked on `5d1514a7`). No new fault.

## Sixth check on the server, 2026-12-29 11:47 IST

READ-ONLY, release `6ca03f27`, owner's Chrome and sign-in. Nothing was saved. BC-35 and BC-36 are fixed on the server. No new fault.

| Step | Result on the server |
| --- | --- |
| Logo in all four themes | White field, readable |
| Dark theme `sap_horizon_dark` | Texts on 18 screens have enough contrast (at least 3 to 1); orders due for delivery without rows, because no plant was entered |
| Unknown inquiry | One message, no label "Open"; a real inquiry keeps its label |

## High

| ID | Screen | Steps | Expected | Actual | Cause |
| --- | --- | --- | --- | --- | --- |
| BC-01 | Purchase orders, sales orders, sales inquiries, invoices, maintenance orders, notifications, installed equipment | Search for a longer text, for example a full supplier or customer name | Matching rows, or "nothing found" | SAP refuses with "Reduce search term length". Purchase orders: "Bad Gateway". Inquiries: all 701 old rows stay and no message appears. Invoices: old rows stay. Notifications and equipment show the technical SAP address. Limit: over 10 characters in sales; 12 worked and 14 failed in notifications | Confirmed. The full text is also compared with short number fields: `PurchaseOrderTableFilter.js:158`, `SalesOrderTableManager.js:84`, `SalesInquiries.controller.js:160`, `CustomerInvoiceFilterManager.js:127`, `MaintenanceOrderAdapter.js:181`, `MaintenanceNotificationAdapter.js:538`; for equipment the exact lines are assumed |
| BC-02 | Quarantine labels, MIB labels | Press "4x6 Labels" or "Preview Sticker" | The label PDF appears | A success message, but the preview area stays empty | Confirmed. UI5 rejects `blob:` addresses until the app allows them; the app never does. Allowed for a test in the checker's own tab, the PDF appeared (quarantine). The drawing preview uses the same control (assumed) |
| BC-03 | Handling units | Filter by plant or storage location | All units of that plant | Most are missing: plant 1110 gives 259, the newest from March, although newer ones exist; location `CS02` gives 0 | Confirmed. `HandlingUnitListReader.js:45` filters on the header, which is often empty; the list fills the shown value from the first item (line 104) |
| BC-04 | Create customer return | Choose a reference document, then choose another | The line uses the new document | The line keeps the old document. The code sends the line's value first, so SAP would get the wrong reference (not tried) | Confirmed. `CreateCustomerReturnItemManager.js` `onReferenceDocChange` fills only empty lines; `CustomerReturnRfcCreator.js:76` |
| BC-05 | Quarantine labels | Press "Preview Labels" | A PDF, or a clear reason | Always "Service Unavailable" | Confirmed. The function is switched off on purpose (`srv/wm/quarantine-label/service.js:18`); the user does not see the reason |
| BC-06 | Maintenance orders | Press Created, Released, Completed or Closed | An answer in about 5 seconds | About 29 seconds, every time | Confirmed. SAP cannot filter by status text, so all 57,732 orders are read (`MaintenanceOrderAdapter.js:541`); a first page never uses the kept result |
| BC-07 | Invoices | Use a window 1,024 pixels wide | All columns reachable | The columns right of "G/L Status", including the actions, are cut off and cannot be scrolled to | Confirmed in the browser: table 217 pixels wider than its area, page overflow hidden |

## Medium

| ID | Screen | Actual result | Cause |
| --- | --- | --- | --- |
| BC-08 | Sales orders, orders due | Searching by customer name finds nothing, although the name is in the list. No hint | Sales orders confirmed: SAP cannot search it (`SalesOrderTableManager.js:82`). Orders due: assumed |
| BC-09 | SAP system log | With more than 500 entries the oldest 500 are shown and the newest are missing | Confirmed: `SystemLogAdapter.js:196`. The audit log also cuts at 500 (`SecurityAuditLogAdapter.js:337`); its order is not checked |
| BC-10 | Create customer return | Category "Invoice" still offers only sales orders; existing invoices are not found. Sales area, unit and storage location have no value help; items are not taken over from the reference | First part confirmed: `CustomerReturnValueHelp.js:183` ignores the category |
| BC-11 | Create sales order | "Ready to Submit" appears although date, payment terms and quantity are empty | Confirmed: `SalesOrderValidator.js:236` |
| BC-12 | MIB labels | The SAP label is not available: `Z_MM_MIB_LABEL_PDF` is not installed. The app uses its own label instead | Confirmed by the server log. Owner: SAP Basis or ABAP |
| BC-13 | Handling units | Typing "Active" in the status filter gives a technical type error. The filters have suggestions but no value help | Assumed: the text is sent as the one-character code |
| BC-14 | Packing instructions | Search finds only the mostly empty external name, not the visible number or name. Component materials have no names | Assumed |
| BC-15 | Create purchase order, sales order and inquiry | Many codes have no name beside them (STANDARD.md, section 4). Inquiry: "Customer Group 2" is required but has no value help; three fields are offered that the app itself says it cannot send | Assumed |
| BC-16 | Quarantine labels | After an error for a date range over 31 days, the old plant's list stays under the new plant | Assumed |
| BC-17 | Several | Slow: handling unit detail 4 to 5.6 s, customer defaults in the sales order 5.6 s, audit log 6.6 s | Confirmed for the audit log (all rows of the window are fetched) and handling units (three reads one after the other); customer defaults not reproduced |
| BC-18 | Purchase order detail | "Release Completed: Pending Release (Approval Required)" stands beside the status "Sent" and "Complete" | Confirmed. UI5 passes the flag as the text "No", which counts as true; SAP says the release is complete for all sent orders |

## Low

| ID | Screen | Actual result |
| --- | --- | --- |
| BC-19 | Inquiry, delivery, MIB, quarantine | Leading zeros: items `000010`, materials, transfer orders and contact persons |
| BC-20 | All | Four date formats (`2026-12-11`, `11 Dec 2026`, `28-12-2026`, `2 Sept 2025`); amounts with and without separators; three decimals for INR and USD |
| BC-21 | Returns, orders due | The number in the title does not follow search or tab |
| BC-22 | SAP audit log | Raw time stamp; successful sign-ins are shown as red errors |
| BC-23 | Purchase order, inquiry, users, notification detail | Codes without a name: document type, payment terms, organisation, user type, notification type, plant |
| BC-24 | Value helps | Duplicate rows for channel and division; "0001 0001" for payment terms; SAP sample entries (plants 0001 and 0003); an empty first row for storage location; "No data" without a reason for account assignment |
| BC-25 | Invoices | Oldest first; cancelled ones show "Transferred" and year "0000"; the three status tiles add up to 455 of 525 |
| BC-26 | Dashboard, menu | One tile without icon and figure, subtitles cut off. After a fresh start the menu label "Overview" covers the page title |
| BC-27 | Create purchase order | "Cancel" throws the input away without asking |

## Screens

| Screen | Result | Faults | Not checked |
| --- | --- | --- | --- |
| `login` | not checked | | Needs a sign-out |
| `default`, `dashboard` | faulty | BC-26 | Every tile's target |
| `dashboard` › users | faulty | BC-23 | Export |
| `dashboard` › SAP logs | faulty | BC-09, 17, 22 | |
| `roleRights` | not checked | | The owner's user lacks the role; the app refuses with a clear message |
| `purchaseOrders` | faulty | BC-01 | |
| `purchaseOrderDetail` | faulty | BC-18, 23 | |
| `createPurchaseOrder` | faulty | BC-15, 24, 27 | Saving |
| `salesInquiries`, `salesInquiryDetail` | faulty | BC-01, 19, 23 | |
| `createSalesInquiry` | faulty | BC-15, 19 | Saving |
| `salesOrders` | faulty | BC-01, 08 | Creating a delivery |
| `createSalesOrder` | faulty | BC-11, 15, 17, 24 | Saving |
| `customerInvoices` | faulty | BC-01, 07, 25 | Cancel dialog, release |
| `customerReturns` | faulty | BC-21 | |
| `createCustomerReturn` | faulty | BC-04, 10 | Saving |
| `ordersDueForDelivery` | faulty | BC-08, 19, 21 | Width of 1,024 pixels; three older faults are fixed in `8ec18c6f`, not deployed |
| `wmHandlingUnits`, `wmHandlingUnitDetail` | faulty | BC-03, 13, 17 | Label preview (it only prints or downloads) |
| `wmPackingInstructions`, `wmPackingInstructionDetail` | faulty | BC-14 | Saving |
| `wmQuarantineLabels` | faulty | BC-02, 05, 16, 19 | Printing |
| `wmMibLabel` | faulty | BC-02, 12, 19 | Printing |
| `maintenanceOrders` | faulty | BC-01, 06 | Applying the filter dialog |
| `maintenanceOrderDetail` | faulty | BC-20 | Drawing preview (the order has none), value helps in the add dialogs, saving |
| `createMaintenanceOrder` | faulty | BC-24 | Saving; everything else tried worked |
| `maintenanceNotifications` | faulty | BC-01, 23 | Applying the priority filter |
| `createMaintenanceNotification` | faulty | BC-24 | Saving; the start from an equipment row fills plant, equipment and location correctly |
| `installedEquipment` | faulty | BC-01 | |

## Not checked

| ID | What | Owner | Next step |
| --- | --- | --- | --- |
| NC-1 | Saving, releasing and changing on every screen | Repository owner | Give a written "go" for each write, naming system and data |
| NC-2 | `roleRights` and users with fewer rights | Repository owner | Sign in with a user who has the role, and one with fewer rights |
| NC-3 | `login` page, printing, downloads, phones | Repository owner | Decide whether a second round is needed |
| NC-4 | Real clicks for list, detail and "Back": done for purchase orders only (they work, and sorting is kept). Sorting: purchase orders only. Direct address: not opened for each screen | Repository owner | Repeat while the faults are being fixed |
| NC-5 | Width of 1,024 pixels: measured on 20 screens in an embedded frame, not by eye on each | Repository owner | Look at the fixed screens at that width |

## Server log

The log of the 45 minutes before about 15:20 was read. All its 4xx and 5xx errors belong to BC-01, BC-05 and BC-12. BC-02 leaves no trace
there, because it happens in the browser. The minutes after that were not read.
