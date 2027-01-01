# PM input automation: opportunity assessment (2026-12-31)

**Status:** The owner approved P1 on 2026-12-31. A1 to A5 are built (2026-12-31 16:15 IST), not yet released. P2 and P3 are proposals only. The text below describes the state before P1.
**Scope:** the PM tab of the dashboard and every screen and dialog behind it.
**Method:** code reading, and READ-ONLY calls to the connected SAP system with the connection user. No SAP write, no configuration change.

## 1. Result in short

1. **Most of the answer is already in SAP master data.** For machines (equipment category M, 9,990 records), planning plant, maintenance plant and cost center are filled in 100%, the main work center and planner group in 99%. The app reads the equipment but drops the work center, planner group and cost center.
2. **An order created from a notification can need almost no typing.** 149 of 186 manual orders (80%) have a notification. SAP customizing names the order type for each notification type, and it matched the order in 149 of 149 cases. The work center on the notification matched in 143 of 143. Today the user enters both.
3. **The default notification type is wrong for this company.** The app proposes `M1`. Its order type `PM01` is not set up in any of the eight company plants. The type used in practice is `BD` (203 of 299 manual notifications, 68%).
4. **Some ideas should not be built.** SAP already fills the planner group and work center of a notification. Priority cannot be predicted well enough to fill it.

Recommended first step: package 1 in section 7 (A1 to A5). It needs no SAP change and no new SAP service.

## 2. Evidence rules

- **CONFIRMED:** seen in the code or in live SAP data on 2026-12-31.
- **INFERRED:** follows from data, not proven by a test.
- **UNKNOWN:** needs an answer or a test first.

**Manual orders** are the 186 orders without a maintenance plan that a person created. The other 57,944 of 58,130 orders come from maintenance plans and need no user input. **Manual notifications** are 299 notifications that belong to no plan order and are not of type `PR` or `CN`. Both groups are small and may contain test entries, so read the percentages as a direction, not as an exact forecast.

## 3. System facts (CONFIRMED)

| Subject | Finding |
| --- | --- |
| Release | S/4HANA 2024: `S4CORE` 109, `SAP_BASIS` 816 |
| Equipment data | Service `EAM_OBJPG_TECHNICALOBJECT_SRV/C_ObjPgTechnicalObject`, already used by the app, also returns `MainWorkCenter`, `MainWorkCenterPlant`, `MaintenancePlannerGroup`, `CostCenter`, `ABCIndicator`. A live read of one machine matched the SAP tables in all fields compared |
| Notification data | `API_MAINTNOTIFICATION` also returns `MainWorkCenter`, `MainWorkCenterPlant`, `MaintenancePlannerGroup`, `MaintenancePlant`. Work center filled in 190 of the 200 newest manual notifications |
| Order type per notification type | Customizing table `TQ80`, field `AUART`: `BD` to `ZBDN`, `PD` to `ZPRD`, `SD` to `ZSHD`, `JC` to `ZJBC`, `PR` to `ZPRE`, `CN` to `ZCAL`, `M1` to `PM01` |
| Order types per plant | Table `T399X`: the eight company plants have only `ZBDN`, `ZCAL`, `ZJBC`, `ZPRD`, `ZPRE`, `ZSHD` |
| Functional locations | 1,136 records. Plant filled in 100%, but work center and planner group in only 1 record. They can derive the plant only |
| Bills of material | One equipment has a BOM, no functional location has one |
| Task lists | 127 general maintenance task lists, 126 with a text. Used on 4 of 186 manual orders |
| Storage location in the material master | Empty for all 131 components on manual orders |
| SAP user parameters | `IWK` (planning plant): 0 users. `WRK` (plant): 24 users |
| Customer enhancements | Active own implementations of `WORKORDER_UPDATE` (3) and `NOTIF_EVENT_SAVE` (1) exist. No `IWO1` (order) customer exit is assigned in table `MODACT`. What the implementations do is UNKNOWN |

## 4. What already works

These need no work, and a new feature must not duplicate them.

| Screen | Already automatic |
| --- | --- |
| Create notification | Reported By (signed-in user), date and time of the malfunction, functional location from equipment, priorities limited to the type, required dates shown for the priority, notification types limited by SAP authorization |
| Create notification from Installed Equipment | Plant, equipment, functional location |
| Create order from a notification | Description, both plants, equipment, functional location, priority |
| Create order | Maintenance plant from planning plant, order types limited to the plant |
| Add operation | Next number, control key, work center, plant; for external operations material group, purchasing organization, cost element, quantity, currency |
| Add component | First operation, quantity 1, plant, item category; unit from the chosen material |
| Gate pass | Plants, storage locations, all sendable components |
| Upload drawing | Order, equipment, tag number, revision, description |
| SAP on saving a notification | **Planner group and work center.** The screen does not send them, yet 51 of 51 notifications with a reporter have a work center and 45 of 48 a planner group, where the equipment has one (INFERRED: SAP copies them from the equipment) |

## 5. Screen by screen matrix

Kind: **Std** = SAP standard function or master data, **Cfg** = SAP configuration, **App** = change in this app only.

| ID | Screen, field | Today | Proposed | Kind | Prio |
| --- | --- | --- | --- | --- | --- |
| A1 | Create order: Order Type | Typed or picked, also with a notification | From the notification type (`TQ80`) | Std data, App reads it | **P1** |
| A2 | Create order: Main Work Center | Typed or picked, also with a notification | From the notification | App | **P1** |
| A3 | Create order: plants, Work Center, Functional Location | Equipment fills plant and location only, and only when picked from a list | Equipment fills all of them, typed or picked | App | **P1** |
| A4 | Create notification: Type | `M1` proposed, usually changed | Propose `BD` | App | **P1** |
| A5 | Create notification: Plant | Chosen first; equipment does not fill it | Equipment fills the plant | App | **P1** |
| A6 | Create notification: after saving | Back to the list, find it again, open it, create order | Button "Create order" on the success message | App | P2 |
| A7 | Installed Equipment | Only "Report" | Also "Create order" with the equipment | App | P2 |
| A8 | Create notification: Equipment | No warning about an open notification | Show open notifications of the equipment | App | P2 |
| A9 | Create notification: Breakdown | Always off | Propose on for type `BD` | App, owner decides | P2 |
| A10 | Create notification: Malfunction start | Today and now for every type | Propose only for `BD` and `M1` | App, owner decides | P2 |
| A11 | Create notification: Related Order | Free text, no value help | Search help limited to the equipment | App | P2 |
| A12 | Lists and Installed Equipment: Plant filter | Empty after each sign-in or reload | Remember the last choice | App | P2 |
| A13 | Add component: Storage Location | Empty | From the material master | Std master data, small App part | P2 |
| A14 | Order: Activity Type | Not on the screen; empty on 173 of 186 orders | Default per order type (`T350-ILART`) | Cfg | P2 |
| A15 | Create order: Operations, Components | Added one by one | Assign a task list | Std function, App | P3 |
| A16 | Add component: Material | Search the whole plant | BOM first, then materials used before on this equipment | Std master data, App | P3 |
| A17 | Add operation: external service | Supplier, purchasing group, lines, prices typed | Copy from an earlier external operation | App | P3 |
| A18 | Equipment fields on a phone | Type or search | Scan a code | App | P3 |

**No opportunity found:** the three lists beside A12, release, schedule and technical completion (one click with a confirmation), notification detail, drawing review.

## 6. Details

### 6.1 P1: high effect, low effort

#### A1. Order type from the notification type

- **Today:** [`_applyNotificationData`](../../app/fiori-app/webapp/modules/pm/maintenance-order/controller/CreateMaintenanceOrder.controller.js:272) copies six fields but not the order type. The search returns the notification type; the handover from the notification detail does not carry it.
- **Proposal:** fill Order Type from `TQ80-AUART` when the plant has that type. Otherwise leave it empty.
- **Standard or custom:** the rule is SAP customizing that already exists. The app only reads it. A mapping table in the app would be duplicate logic.
- **Dependencies:** `TQ80` is already read by the notification adapter; the order service needs the same read and one more response field.
- **Feasibility:** high. **Effect:** one field less on 80% of manual orders; matched 149 of 149.
- **Risk:** low. `I1` and `OS` have no order type, `M1` gives a type the plants do not have: the field stays empty.
- **Tests:** unit tests for each case above; browser test from list and from detail.

#### A2. Main work center from the notification

- **Today:** required and always entered, although the notification has it.
- **Proposal:** fill it from `MainWorkCenter`; fall back to the equipment (A3).
- **Standard or custom:** app only, two more fields in an existing read.
- **Feasibility:** high. **Effect:** one field with a long list (107 work centers in the largest plant) less on 80% of manual orders; matched 143 of 143.
- **Risk:** the work center plant can differ from the planning plant (2 of 186 orders). Fill only when they agree with the search help.
- **Tests:** unit tests with and without a work center and with another plant.

#### A3. Equipment fills the order

- **Today:** the plant is filled only when it is empty, the work center never. A typed equipment number fills nothing. After a change of equipment, **the functional location of the previous equipment stays** and could be saved with the new one (CONFIRMED in code: [`onSelectEquipment`](../../app/fiori-app/webapp/modules/pm/maintenance-order/controller/CreateMaintenanceOrder.controller.js:241)).
- **Proposal:** choosing or typing equipment fills planning plant, maintenance plant, work center and functional location, and reloads the order types. A new equipment replaces values that came from the old one. Values the user typed stay.
- **Standard or custom:** app only, more fields from a service already in use.
- **Feasibility:** high. **Effect:** two required fields less on orders without a notification (37 of 186). Agreement with history: work center 97%, planning plant 96%, maintenance plant 100%.
- **Risk:** medium: overwriting user input. The form must remember which values it filled itself.
- **Dependency:** 3,293 of 4,953 machines below another equipment have a functional location in SAP that this service does not return (15 of 15 checked). For them the notification screen says that no functional location is installed, which is misleading. INFERRED: SAP takes the location from the equipment when it is not sent.
- **Tests:** typed and picked number, change of equipment, value edited by the user, equipment without a work center.

#### A4. Default notification type

- **Today:** `M1` is [hard-coded](../../app/fiori-app/webapp/modules/pm/maintenance-notification/controller/CreateMaintenanceNotification.controller.js:249) in two places. None of the 11 `M1` notifications has an order.
- **Proposal:** propose `BD` when the user may create it, else the first allowed type.
- **Standard or custom:** app. No SAP default for this was found (UNKNOWN whether one exists).
- **Feasibility:** high. **Effect:** right for 68% of manual notifications instead of 4%.
- **Risk:** a user may save `BD` for work that is not a breakdown. The owner must confirm the type.
- **Tests:** allowed types with and without `BD`; form reset.

#### A5. Plant from the equipment

- **Today:** the search returns the plant of the equipment, but [`_applyEquipmentSelection`](../../app/fiori-app/webapp/modules/pm/maintenance-notification/controller/CreateMaintenanceNotification.controller.js:351) ignores it. A later change of plant clears the equipment.
- **Proposal:** equipment fills an empty plant. Move Equipment above Plant. The plant remains a filter for users who start with it.
- **Standard or custom:** app only.
- **Feasibility:** high. **Effect:** one required field less; same plant in 273 of 281 notifications (97%).
- **Risk:** the plant must not clear the equipment that filled it. The server keeps checking the user's plants.
- **Tests:** equipment first, plant first, plant outside the user's authorization.

### 6.2 P2: medium effort, or a decision is needed first

| ID | Dependencies and feasibility | Effect | Risk and condition | Tests |
| --- | --- | --- | --- | --- |
| A6 | Existing handover of the notification detail. High | Four steps less for each notification that becomes an order | Only for users who may create orders | Both permissions, uncertain save |
| A7 | Same handover, needs A3. High | Equipment and what it fills, on orders without a notification | None found | Handover, permission |
| A8 | `API_MAINTNOTIFICATION`, filter on the technical object and phase. High | 118 manual notifications followed one of the same equipment and type within 7 days, 81 with the same text. Some may be tests or real repeats | Information only, never a block: repeated failures are real | Open, completed and no notification; failed read |
| A9 | Screen rule. High | Marked on 158 of 203 `BD` (78%), on 0 of 71 `PD`, `SD`, `JC` | Changes breakdown statistics if users do not check it. Owner decides | Type change, user change stays |
| A10 | Screen rule. High | No input saved; better data. Date set on 203 of 203 `BD`, on 28 of 71 others | Users who rely on the proposal. Owner decides | Each type |
| A11 | Order search exists. Medium | Avoids typing errors; [STANDARD.md](../architecture/STANDARD.md) requires a value help on SAP keys | Few notifications use the field | Search, wrong number |
| A12 | Browser storage. High | One filter less per visit. 19 of 28 creators worked in one plant only | Not across devices. Only the plant code is stored. SAP parameter `IWK` would be the standard way, but no user has it | Reload, other user on the same browser |
| A13 | Material master per plant, then one read. Medium | Used location is `HS01` for 74 of 93 components in plant 1120 | Needs master data first: a fixed value in the app would hide the gap | Filled, empty, other plant |
| A14 | Customizing by the SAP team. High | No input saved; better reports | Transport and test by SAP. Value per type is UNKNOWN | Test order per type |

### 6.3 P3: complex, or master data is missing

| ID | Dependencies and feasibility | Effect | Risk and condition | Tests |
| --- | --- | --- | --- | --- |
| A15 | Function `AssignTaskList` exists in `API_MAINTENANCEORDER`. Its behavior is **not proven** | Largest saving per order: all operations in one step | Needs a test order in SAP with a written "go". Task lists were made for preventive work; use for repairs is UNKNOWN | Read-back of operations |
| A16 | Equipment BOMs (standard) or order history (app). Medium | 22 of 91 materials appear on two or more orders | With one BOM in the system, the scope "Order Materials" is nearly always empty. History alone is thin | No history, other plant |
| A17 | Earlier operations and service lines. Medium | Up to six fields; 126 external operations exist | Old prices and suppliers must be shown as old | Copy, change, closed supplier |
| A18 | Barcode control of UI5. Medium | Replaces the search on site | UNKNOWN whether equipment carries a code | Camera refused, unknown code |

### 6.4 Checked and not recommended

| Idea | Reason |
| --- | --- |
| Send planner group and work center with a notification | SAP already does it. The service accepts the fields, but a second rule could contradict SAP |
| Fill the priority | The user's previous value is right in 73%, the equipment's in 63%, and 131 of 203 `BD` have none. A wrong priority sets wrong required dates |
| Derive priority from the ABC indicator | 12,077 of 12,662 equipments have `B`: it does not separate anything |
| Propose a cost center for the order | Only 3 of 174 orders with a cost center on the equipment have none |
| Propose a purchasing group per plant | The most frequent one covers only about half of the external services in the largest plant |
| Derive work center or planner group from the functional location | Filled in 1 of 1,136 |
| New BAdI code | Everything in P1 and P2 works without it. The content of the existing implementations is UNKNOWN |

## 7. Expected effect

Required and usually changed entries per document, counted on the screens:

| Path | Today | After P1 | Remaining |
| --- | --- | --- | --- |
| Notification from the PM dashboard | 4: type, description, plant, equipment | 2 | Description, equipment (type if it is not `BD`) |
| Notification from Installed Equipment | 2: type, description | 1 | Description |
| Order from a notification with a priority | 2: order type, work center | 0 | Check and save |
| Order from a notification without a priority | 3 | 1 | Priority |
| Order without a notification | 6: type, description, priority, planning plant, work center, equipment | 4 | Type, description, priority, equipment |

The time saved was not measured.

## 8. Implementation roadmap

Each package is a separate change with its own tests and approval.

| Step | Content | Needs from the owner |
| --- | --- | --- |
| 0 | Review this document, answer section 9 | Decisions |
| 1 | **P1:** A1, A2, A3 (order), then A4, A5 (notification) | Approval; type for A4 |
| 2 | A6, A7, A8, A12, then A11 | Approval |
| 3 | A9, A10 | Business decision |
| 4 | A13, A14: SAP team maintains data and customizing | Request to the SAP team |
| 5 | A15 to A18, one at a time | "Go" for the test write in A15; data owners |

**Rules for all packages**

- A proposal fills an empty field or one the app filled itself. It never replaces a value the user entered.
- Show where a value comes from, as the notification screen does for the functional location.
- Checks on the server, authorization and plant scope stay unchanged.
- Read SAP data with the rights of the signed-in user. A failed read costs the proposal, never the form.
- Extend the existing searches. The equipment, plant and location searches exist twice, in both PM adapters, and already differ; do not add a third.
- P1 and P2 app changes need no change of the app database or of SAP. Rollback is the previous app version.
- A live create test needs a separate written "go".

## 9. Open questions

1. **A4:** Built with `BD` as proposed (P1 approved by the owner, 2026-12-31).
2. **A9, A10:** Should breakdown and malfunction start follow the notification type?
3. **Priority on orders:** the app requires it, but SAP accepts orders without one: 86 of 186 manual orders have none. Keep it required?
4. **A14:** Which activity type belongs to each order type?
5. **A15:** May the 127 task lists be used for repair orders?
6. **SAP team:** What do the own implementations of `WORKORDER_UPDATE` and `NOTIF_EVENT_SAVE` do? They run on each save and may already set or check fields.

## 10. Not verified

- Screens in the browser with a real SAP sign-in. The fields come from the views and controllers.
- Whether an ordinary SAP user may read all proposed fields. The reads used the connection user.
- SAP's own derivation in a new order, because that needs a write.
- Metadata of `API_FUNCTIONALLOCATION` and `API_MAINTENANCETASKLIST`: SAP answered 403. No proposal depends on them; A15 may.
- Whether SAP's standard app for creating notifications can be used. Its service `EAM_NTF_CREATE` answers, but the app itself was not checked.
