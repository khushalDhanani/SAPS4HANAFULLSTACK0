# Plan: "Created By" on both PM lists

Base commit: `83573274`. UI change only. SAP access: READ-ONLY.

> Changed after the build (repository owner, 2026-12-31): the lists show the name of the creator, not the SAP user ID, and never `IP10` and a date. This needed a service change. See `WORKSTATUS.md`, Changes Log.

## Goal

The Maintenance Orders and Maintenance Notifications lists show who created each document in SAP (the SAP user ID, as the detail screens do).

## Confirmed facts

- Both tables have six columns in this order: Number, Description, Equipment, Priority, Status, Date.
- Order items carry `createdByUser` (`MaintenanceOrderAdapter._formatRow`; `srv/pm/maintenance-order/service.cds`). Notification items carry `createdBy` (`MaintenanceNotificationAdapter.listNotifications`; `srv/pm/maintenance-notification/service.cds`). Both come from SAP `CreatedByUser`. No service, adapter or database change is needed.
- `reportedBy` is a different SAP field and is not used.
- No PM list controller and no PM rule in `webapp/css/style.css` reads a column by position or count. Only `test/e2e/pm/verifyPmScreens.e2e.js` expects six cells. Its cell indexes 2 (equipment) and 4 (status) do not move, because the new cell is index 5 and Date becomes index 6.
- The Equipment and Date columns already use `minScreenWidth="Desktop" demandPopin="true"`: a normal column from 1024 px, in the pop-in with its label below that.

## Files

All files exist and are modified; none is created or deleted.

| File | Change |
| --- | --- |
| `app/fiori-app/webapp/i18n/i18n.properties`, `app/fiori-app/webapp/i18n/i18n_en.properties` | Add `pmColCreatedBy=Created By` between `pmColStatus` and `pmColDate` |
| `app/fiori-app/webapp/modules/pm/maintenance-order/view/MaintenanceOrders.view.xml` | Add column and cell before Date |
| `app/fiori-app/webapp/modules/pm/maintenance-notification/view/MaintenanceNotifications.view.xml` | Add column and cell before Date |
| `test/e2e/pm/verifyPmScreens.e2e.js` | Expect seven cells; check the creator on both lists at three widths |
| `docs/e2e-coverage-matrix.md` | Record the run in the `maintenanceOrders` and `maintenanceNotifications` rows |
| `WORKSTATUS.md` | Log entry and Current Status |

## Steps

1. Add the i18n key to both bundles.
2. In both views, insert this column before the Date column:

   ```xml
   <Column minScreenWidth="Desktop" demandPopin="true" popinDisplay="Inline" importance="Medium">
       <Text text="{i18n>pmColCreatedBy}" />
   </Column>
   ```

   Change the comment "6 Key Fields Only" above each table to "7 Key Fields Only".

3. Insert the cell before the Date cell:
   - Orders: `<Text text="{= ${pmMaintOrdersView>createdByUser} || '—' }" />`
   - Notifications: `<Text text="{= ${pmMaintNotifsView>createdBy} || '—' }" />`
4. In `verifyPmScreens.e2e.js`:
   - Change 6 to 7 in all four strings (count check with its message, log line, error prefix, step name) and name both lists in the header comment.
   - Add `verifyCreatedBy(baseUrl)`; `verifyPmScreens` adds its `{ errors, details }` to the result. It opens a new `openSession` for each width (1440, 768, 375 px) through `contextOptions.viewport`. Step name: `Created By <list> <width>px`.
   - On `pmMaintOrdersTable` (`createdByUser`) and `pmMaintNotifsTable` (`createdBy`), compare every row's cell 5 with the creator in the row's model data, or "—" when it is empty. FAIL when no row of a list has a creator.
   - Check the rendered page, not only the control text. At 1440 px the header is a visible column and the cell is in the main row. At 768 and 375 px the header is not a visible column, and every row's pop-in shows the label "Created By" and the value.
   - Report the number of distinct creators, not the user IDs.
5. Record the run in `docs/e2e-coverage-matrix.md` (status icons stay unchanged; the notifications row now cites `verifyPmScreens.e2e.js`) and in `WORKSTATUS.md`.

## Tests

- TEST UPDATED: `test/e2e/pm/verifyPmScreens.e2e.js`, run with `TARGET_URL=http://localhost:<free port> node test/e2e/pm/verifyPmScreens.e2e.js` against this working tree started on that port (port 4004 can serve another version), with live SAP reads behind the write guard.
- `npx jest test/unit/pm test/unit/frontend test/unit/tools test/unit/controller`, `npm run lint`, `npm --prefix app/fiori-app run lint`, `npm run scan:secrets`, `git diff --check`, `npm --prefix app/fiori-app run build`.
- Unit coverage gate: `npx jest test/unit --coverage --coverageThreshold='{}'` (lines above 98%) and `npm run test:coverage`.

## Risks and rollback

- If one technical user created most documents, the column shows that user. Report it; do not replace the value in the app.
- Known limit: the search finds a creator on the notifications list (`MaintenanceNotificationAdapter.js:547`) but not on the orders list (`MaintenanceOrderAdapter.js:234`). Not changed here.
- Rollback: revert the files above. No data changes.
