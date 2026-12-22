# F24 follow-up — Minimum SAP authorization for the self-hosted connection user

Date: 2026-12-08. Source finding: F24 in [rbac-security-audit-2026-12-08.md](rbac-security-audit-2026-12-08.md).
Status: **proposal for SAP Basis**. No SAP change was made, and none can be made from this repository.

## Problem

The SAP user that the self-hosted `/opt/sap` backend connects with (`S4_USERNAME`) holds the `SAP_ALL` profile and several hundred roles, including basis, authorization and client-copy administration. This was CONFIRMED by a READ-ONLY `RFC_READ_TABLE` read of `UST04` and `AGR_USERS` on 2026-12-08.

## What the app does as the connection user

Updated 2026-12-22 from the current code. Every other SAP call of a user request runs with the signed-in user's own SAP
password. In production a call outside a request is refused unless the code asks for the connection user
(`resolveSapAuth` in `srv/integration/s4hana/SapRequestContext.js`), so this list is complete for `srv/`.

All calls only read.

| # | When | Code | SAP function | Tables |
|---|---|---|---|---|
| 1 | Sign-in: SAP roles of the user | `createRfcFetchDetail` in `srv/auth/sapRoleMapper.js` | `BAPI_USER_GET_DETAIL` | none |
| 2 | Sign-in, and every 2 minutes for all users: roles, authorizations, plants | `srv/integration/s4hana/admin/SapAuthorizationReader.js`, started by `srv/authorization/sapSyncScheduler.js` | `RFC_READ_TABLE` | `USR02`, `USER_ADDR`, `UST04`, `USH02`, `AGR_USERS`, `AGR_AGRS`, `USOBHASH`, `AGR_1251`, `AGR_TCODES`, `AGR_1252` |
| 3 | Sign-in: allowed PM notification types | `getAuthorizedNotificationTypes` in `MaintenanceNotificationAdapter.js` | `RFC_READ_TABLE`, `AUTHORITY_CHECK` for the user who signs in | `TQ80` |
| 4 | Lock monitor and password-expiry job | `UserTableReader.js`, `UserHistoryReader.js` | `RFC_READ_TABLE` | `USR02`, `USER_ADDR`, `USH02` |
| 5 | Maintenance orders: status texts, order types per plant | `_getStatusMaps`, `getValueHelps` in `MaintenanceOrderAdapter.js` | `RFC_READ_TABLE` | `TJ02T`, `TJ30T`, `T399X` |
| 6 | Only when row 2 cannot use RFC | `readAllUsersAndRolesViaHttp` in `SapAuthorizationReader.js` | OData `/sap/opu/odata/iwfnd/USERSERVICE` | none |
| 7 | Only when an Admin calls the diagnostics with `includeServices=true` | `srv/common/health.js` | OData metadata and reads of the registered services | none |

`USR02` is read by field name; the password-hash fields are never read. The connection user needs **no** write
authority and no user maintenance: lock and unlock run as the signed-in Admin.

## Proposed role (for Basis to build and verify)

The function and table names come from the code. The authorization objects and values are standard SAP, but **Not
verified** in this system: Basis confirms them with the trace.

| Need | Proposed authorization |
|---|---|
| Call the functions | `S_RFC`: `ACTVT = 16`, `RFC_TYPE = FUNC`, `RFC_NAME` = `RFC_READ_TABLE`, `BAPI_USER_GET_DETAIL`, `AUTHORITY_CHECK`, plus the technical functions that the trace shows |
| Read the tables | `S_TABU_NAM`: `ACTVT = 03`, `TABLE` = `USR02`, `USER_ADDR`, `UST04`, `USH02`, `AGR_USERS`, `AGR_AGRS`, `USOBHASH`, `AGR_1251`, `AGR_TCODES`, `AGR_1252`, `TQ80`, `TJ02T`, `TJ30T`, `T399X`. No `S_TABU_DIS` with `*` |
| Read user details | `S_USER_GRP`: `ACTVT = 03`, `CLASS` = the groups of the app's users |
| `AUTHORITY_CHECK` for another user | What the trace shows |

Leave rows 6 and 7 out. Without row 6 the sync has no second way when RFC fails. Without row 7 the diagnostics report
missing authorization for the services; `scope=user` checks them as the signed-in Admin instead.

## Safe rollout

**Recommended: a new user, not a change of the old one.** The present user is a dialog user with about 1,000 roles, so
people or other systems may also use it (**Not verified**). With a new user the app can go back in a minute.

1. **Basis, test client:** create a new user of type System (`B`) with the role above.
2. **Basis:** switch on the authorization trace (`STAUTHTRACE`) for the new user.
3. **App owner, test installation:** set `S4_USERNAME` and `S4_PASSWORD` to the new user in the environment file and
   restart the backend. Never send the password by email or put it in Git.
4. **App owner:** run the checks below. **Basis:** add what the trace shows as missing, only for the rows above, and
   repeat until the trace shows no refusal.
5. **Production:** same role and new user. Run `/opt/sap/backup.sh`, keep a safe copy of the old values, then change
   both values and restart the backend at a quiet time. Users enter their SAP password again once.
6. **Basis:** find out who else uses the old user (logon and RFC statistics). Then remove `SAP_ALL` and the roles it
   does not need, or lock it.

**Until step 6 is done:** the app refuses a sign-in only for the user and password now in `S4_USERNAME` and
`S4_PASSWORD` (`srv/auth-service.js`). After step 5 the old user can sign in to the app, and its SAP calls then run
with `SAP_ALL`. Keep the old password secret, and do not leave step 6 open for long.

**Going back:** set the two old values again and restart the backend. This works only while the old user still has its
authorizations, so do step 6 only after the app has run without errors for some days.

## Checks after the change

Several missing authorizations cause no visible error, so check each line:

| Check | Expected | If an authorization is missing |
|---|---|---|
| `/health/dependencies` after 5 minutes | `sapSync` is `FRESH` | `LOCKS_UNVERIFIED` or `STALE`: roles and locks from SAP are no longer updated |
| Sign-in of a user with SAP roles | The usual tiles and plants | The user gets only `APP_DEFAULT_ROLES` |
| Sign-in of a PM user | The usual notification types | Types are missing |
| Maintenance order list and create form | Status texts; only the order types of the plant | Codes instead of texts, or other order types |
| Lock monitor status in the Admin screen | Successful polls | Errors in the status |
| Backend log | No `NOT_AUTHORIZED`, `USER_ADDR read failed`, `UST04 read failed`, `USOBHASH read failed` or `falling back to APP_DEFAULT_ROLES` | Names are missing, or `SAP_ALL` holders are no longer marked |

Close the finding (H4) after a read-only `BAPI_USER_GET_DETAIL` for the user in `S4_USERNAME` shows no `SAP_ALL`, and
Basis confirms that the old user no longer has it.

## Out of scope / not verified

- **BTP:** the BTP destination's technical user runs **every** SAP call on BTP (F1), so it needs the union of all module authorities. That is a separate design decision (principal propagation, recommendation 1). Whether it is the same SAP user is NOT VERIFIED.
- The exact `S_RFC` function-group or function-name values and the authorization needed for `AUTHORITY_CHECK` on another user are NOT VERIFIED.

## 2026-12-17 Re-verification (N1 / H4)

History. The tables found here are included in the lists above.

- **READ-ONLY SAP check (`2026-12-17`):** Executed `BAPI_USER_GET_DETAIL` inside the self-hosted `saps4hana-backend` container for `S4_USERNAME` (username withheld per `AGENTS.md`). Result: `hasSapAll: true`, `hasSapNew: false`, `profileCount: 103`, `ustyp: "A"` (Dialog user, not System user `B`), `agrUsersCount: 1007`. (`RFC_READ_TABLE` on `UST04` returned `AD 718`.) **CONFIRMED: `SAP_ALL` is still assigned.**
- **Additional connection-user paths found in `srv/` (`2026-12-17`):** Besides rows 1–5 above, the current codebase also uses `{ allowSystemCredentials: true }` in:
  - `srv/integration/s4hana/admin/SapAuthorizationReader.js` (`userRoleSync.js` / `sapSyncScheduler.js`): `RFC_READ_TABLE` on `USR02`, `USER_ADDR`, `UST04`, `USH02`, `AGR_USERS`, `AGR_AGRS`, `USOBHASH`, `AGR_1251`, `AGR_TCODES`, `AGR_1252`; plus HTTP OData fallback `/sap/opu/odata/iwfnd/USERSERVICE/UserCollection` and `/roles`.
  - `srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter.js:285, 291, 604`: `RFC_READ_TABLE` on `TJ02T`, `TJ30T`, `T399X` (`shortcut:` customizing reads).
  - `srv/common/health.js:43, 204`: destination resolution and non-user-scoped diagnostics.
- **Basis note:** Include `AGR_USERS`, `AGR_AGRS`, `USOBHASH`, `AGR_1251`, `AGR_TCODES`, `AGR_1252`, `TJ02T`, `TJ30T`, and `T399X` in `S_TABU_NAM` (plus `USERSERVICE` OData authorization if the HTTP fallback is used) when running the `STAUTHTRACE` / `SU53` trace before removing `SAP_ALL`.
