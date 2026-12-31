# Email for waiting purchase requisitions: setup request for the SAP team

**Status:** open. The owner chose the SAP workflow on 2026-12-31. Nothing is changed in SAP. Every step below is a WRITE in SAP: the SAP team does it, after the owner has approved it for the named system and client.

**Goal:** when a requisition waits for approval, the approver of its purchasing group gets one email (owner, 2026-12-31: by purchasing group).

**Cause:** the release code has no workflow, so SAP creates neither an inbox item nor an email.

## What SAP has today

*Read READ-ONLY on 2026-12-31 in `DS4`, client 220. CONFIRMED unless marked.*

| Topic | State |
| --- | --- |
| Example | Requisition `10046581`, type `ZNB`, group `130`: blocked, release group `D4`, strategy `R4`, code `10` |
| Release code | `T16FC-FRGWF` is empty, "No Workflow", for `D4`/`10` and for all other codes |
| Approvers | `T16FW` and `T16F_PROCESSORS` are empty |
| Workflow | `WS20000077` is active and linked to `BUS2105`, event `RELEASESTEPCREATED`; the link is switched on. It has never run for a requisition |
| Tasks in it | `TS20000159`, `TS20000161`, `TS20000162`; no agent is assigned (`HRP1001`). UNKNOWN: whether they are set as general tasks |
| Notification | Programs `SWN_SELSEN` and `RSWUWFML2` exist; neither has a job. Only filters delivered by SAP exist |
| Mail sending | Works: send job every minute, mail server active |
| Client 220 | Customizing changes are not allowed (`T000-CCCORACTIV` is `2`). The settings must come by transport from the customizing client. INFERRED: client 100, the only one of type customizing |
| Volume | Group `D4`: 34 requisition items not deleted, 8 requisitions waiting, 2 items in December 2026 |

## Document type

- No change needed. `TCOKT-BART_001` (view `V_TCOKT_PM`) gives `ZNB` to all requisitions made from maintenance orders, purchased components included. All 122 requisitions of `PM02` and `PM03` operations that could be read have type `ZNB` and a release strategy.
- Seven requisitions of type `NB` with service items for maintenance orders have no release strategy: `3000000105` to `3000000107` and `3000000191` to `3000000194`. They were not made from the order (INFERRED: typed in by hand). Purchasing decides whether to stop that.
- The release is for the whole requisition. With different purchasing groups in one requisition SAP found no strategy in 5 of 7 cases; none of them comes from an external operation.

## Approver by purchasing group

- Each purchasing group `100` to `136` has a release group of its own (for example `130` is `D4`, `131` is `D5`), all with code `10`. An approver per release group in `T16FW` is therefore an approver per purchasing group. No development is needed for that.
- The purchasing group master (`T024-SMTP_ADDR`) holds an email address for each of these 37 groups, and each belongs to an SAP user that is not locked, except for group `123`. INFERRED: this contact is meant as the approver. The standard workflow takes the address of the approver's SAP user, not this field (INFERRED).
- The contact holds the release right for the group by role in 13 groups: `101`, `103`, `107`, `115`, `116`, `117`, `120`, `122`, `128`, `129`, `130`, `131`, `135`. For `107` only through a very broad role.
- In the other 24 groups the contact has no such role. They would get an email but could not approve. Their approver or role must be settled first.
- Groups `137` to `140` have no email address and no strategy for requisitions.

## Decisions of the owner

1. **Decided on 2026-12-31:** the contacts in `T024` of groups `130` and `131` are the approvers. Both are unlocked, have an email address in their SAP user and hold the release right.
2. **Open:** a deputy for each. The key of `T16FW` is plant, release group and code, so it takes one entry each; a deputy needs a substitution or a shared position.
3. The setting covers every requisition of these groups, not only maintenance. For the other groups the approver is still to be confirmed.

## Steps

| No. | Who | What |
| --- | --- | --- |
| 1 | MM | In the customizing client: set the workflow indicator of `D4`/`10` and `D5`/`10` to `1` (role assignment with group, code and plant, view `V_T16FC`) |
| 2 | MM | In the same client: enter the approver for `D4` and `D5`, code `10`, and each plant (view `V_T16FW`, table `T16FW`). Plants in use: `D4`: `1110`, `1120`, `1130`, `1140`; `D5`: `1110`, `1120`, `1130`, `1140`, `1150` |
| 3 | Workflow | Check that the approver may process the three tasks. Without that the work item has no recipient |
| 4 | Workflow | Check the basic workflow settings in the target client (`SWU3`) |
| 5 | Workflow | Choose and set up one notification program, not both. It must select only the tasks above, or users get emails for all their work items |
| 6 | Basis | Schedule its job; send an email only once per work item |
| 7 | Basis | Check the email address of each approver (`SU01`). At least five holders of the release right have none |
| 8 | MM, Basis | Transport steps 1 and 2 to client 220 |

## Test

Needs the owner's written "go" that names system, client and data.

1. Create a small `ZNB` requisition for group `130` through an external operation (`PM02`). INFERRED: requisitions made before the setup, such as `10046581`, start no workflow.
2. `SWI1`: one work item for the requisition, with the right approver.
3. `SOST`: exactly one email to that person, and it arrives in the mailbox.
4. Approve it in the app as that person. The requisition is released, and the work item disappears from the inbox.
5. The same with group `131`: the email goes to the approver of `131`, not of `130`.
6. Control: a requisition of a group that is not set up creates no work item and no email.

## Risks

- **App and workflow together:** the app releases with `BAPI_REQUISITION_RELEASE_GEN`. INFERRED: the event `RELEASED` closes the work item. Step 4 of the test proves it.
- **Release by the creator:** the workflow does not add this check to SAP. Only the app refuses it.
- **Do not switch `ZNB` to flexible workflow** for this: it would replace the release strategy the app uses.

**Rollback:** set the workflow indicator back to empty and transport it. Work items already created stay until someone completes them. The release strategy itself is not touched.
