# F24 follow-up — Minimum SAP authorization for the self-hosted connection user

Date: 2026-12-08. Source finding: F24 in [rbac-security-audit-2026-12-08.md](rbac-security-audit-2026-12-08.md).
Status: **proposal for SAP Basis**. No SAP change was made, and none can be made from this repository.

## Problem

The SAP user that the self-hosted `/opt/sap` backend connects with (`S4_USERNAME`) holds the `SAP_ALL` profile and several hundred roles, including basis, authorization and client-copy administration. This was CONFIRMED by a READ-ONLY `RFC_READ_TABLE` read of `UST04` and `AGR_USERS` on 2026-12-08.

## What the app does as the connection user

Self-hosted mode uses the connection user only in the paths listed below. Every user request runs with the signed-in user's own SAP password (`SapRequestContext.js`, session mode).

Calls made outside an HTTP request run as the connection user (`SapRequestContext.js:102-107`). The check-4 script on 2026-12-08 demonstrated this: it ran outside a request and logged on with the connection user.

| # | When | Code | SAP call (READ-ONLY) | Tables / fields read |
|---|---|---|---|---|
| 1 | Sign-in: SAP role lookup | `srv/auth/sapRoleMapper.js:293`, `srv/integration/s4hana/admin/UserDetailReader.js:110` | `BAPI_USER_GET_DETAIL` | — |
| 2 | Sign-in: allowed PM notification types | `srv/integration/s4hana/pm/maintenance-notification/MaintenanceNotificationAdapter.js:301-330` | `RFC_READ_TABLE`, `AUTHORITY_CHECK` (object `I_QMEL`, `QMART`, `TCD = IW21`, for the signing-in user) | `TQ80` (`QMART`, `QMTYP = '01'`) |
| 3 | Background lock monitor (`srv/admin/lockNotifier.js:242-248`, started in `srv/admin/service.js:64`) | `srv/integration/s4hana/admin/UserTableReader.js`, `UserHistoryReader.js` | `RFC_READ_TABLE` | `USR02` (`BNAME`, `UFLAG`), `USER_ADDR` (`BNAME`, `NAME_TEXTC`), `USH02` (`MANDT`, `BNAME`, `MODDA`, `MODTI`, `MODBE`, `TCODE`, `REPID`, `UFLAG`) |
| 4 | Background password-expiry notifier (`srv/admin/service.js:65`) | `UserTableReader.js:55-60` | `RFC_READ_TABLE` | `USR02` (`BNAME`, `USTYP`, `UFLAG`, `GLTGV`, `GLTGB`, `PWDCHGDATE`, `TRDAT`, `LTIME`; no password-hash columns), `USER_ADDR` |
| 5 | Health check | `srv/common/health.js:42` | none: it resolves the destination only | — |

None of these paths writes to SAP. The connection user needs **no** write authority, user maintenance (lock/unlock), security-audit-log, system-log or business-module authority. In self-hosted mode those run as the signed-in Admin user.

## Proposed role (for Basis to build and verify)

Authorization object names and field values below are standard SAP, but each one is **Not verified** against this system. Basis must confirm them with an authorization trace before going live.

| Need | Proposed authorization | Status |
|---|---|---|
| RFC logon and the four function modules | `S_RFC`: `RFC_TYPE = FUNC`, `RFC_NAME = RFC_READ_TABLE, BAPI_USER_GET_DETAIL, AUTHORITY_CHECK`, `ACTVT = 16`. Add the RFC system function modules the trace shows (e.g. `RFCPING`, `RFC_GET_FUNCTION_INTERFACE`). | Not verified |
| Read only the listed tables | `S_TABU_NAM`: `ACTVT = 03`, `TABLE = TQ80, USR02, USER_ADDR, USH02` (no `S_TABU_DIS` wildcard) | Not verified |
| Read user details | `S_USER_GRP`: `ACTVT = 03`, `CLASS` = the user groups of the app's users | Not verified |
| Check another user's authorization (`AUTHORITY_CHECK` with `USER`) | Whatever the trace shows; possibly `S_USER_GRP` display | Not verified |
| User type | System user (type B): no dialog logon, password not subject to expiry | Recommended; current type Not verified |

Remove: `SAP_ALL`, `SAP_NEW` (if present) and every composite or single role not needed for the four rows above.

## Safe rollout (Basis, in a non-production client first)

1. Turn on an authorization trace (`STAUTHTRACE` or `ST01`) for the connection user. Run one full cycle:
   - a sign-in with an SAP-role user and with a PM user;
   - one lock-monitor poll;
   - one password-expiry run.
2. Build the role from the trace, limited to the rows above. Assign it to a copy of the connection user, or to the user in a test client.
3. Remove `SAP_ALL` and the extra roles, then repeat step 1 and check `SU53` for failures.
4. In the app, confirm:
   - sign-in still maps roles (otherwise users fall back to `APP_DEFAULT_ROLES`);
   - PM users still see their notification types;
   - the lock monitor status in the Admin UI shows successful polls.
5. Apply the same change in production.

## Out of scope / not verified

- **BTP:** the BTP destination's technical user runs **every** SAP call on BTP (F1), so it needs the union of all module authorities. That is a separate design decision (principal propagation, recommendation 1). Whether it is the same SAP user is NOT VERIFIED.
- The exact `S_RFC` function-group or function-name values and the authorization needed for `AUTHORITY_CHECK` on another user are NOT VERIFIED.

## 2026-12-17 Re-verification (N1 / H4)

- **READ-ONLY SAP check (`2026-12-17`):** Executed `BAPI_USER_GET_DETAIL` inside the self-hosted `saps4hana-backend` container for `S4_USERNAME` (username withheld per `AGENTS.md`). Result: `hasSapAll: true`, `hasSapNew: false`, `profileCount: 103`, `ustyp: "A"` (Dialog user, not System user `B`), `agrUsersCount: 1007`. (`RFC_READ_TABLE` on `UST04` returned `AD 718`.) **CONFIRMED: `SAP_ALL` is still assigned.**
- **Additional connection-user paths found in `srv/` (`2026-12-17`):** Besides rows 1–5 above, the current codebase also uses `{ allowSystemCredentials: true }` in:
  - `srv/integration/s4hana/admin/SapAuthorizationReader.js` (`userRoleSync.js` / `sapSyncScheduler.js`): `RFC_READ_TABLE` on `USR02`, `USER_ADDR`, `UST04`, `USH02`, `AGR_USERS`, `AGR_AGRS`, `USOBHASH`, `AGR_1251`, `AGR_TCODES`, `AGR_1252`; plus HTTP OData fallback `/sap/opu/odata/iwfnd/USERSERVICE/UserCollection` and `/roles`.
  - `srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter.js:285, 291, 604`: `RFC_READ_TABLE` on `TJ02T`, `TJ30T`, `T399X` (`shortcut:` customizing reads).
  - `srv/common/health.js:43, 204`: destination resolution and non-user-scoped diagnostics.
- **Basis note:** Include `AGR_USERS`, `AGR_AGRS`, `USOBHASH`, `AGR_1251`, `AGR_TCODES`, `AGR_1252`, `TJ02T`, `TJ30T`, and `T399X` in `S_TABU_NAM` (plus `USERSERVICE` OData authorization if the HTTP fallback is used) when running the `STAUTHTRACE` / `SU53` trace before removing `SAP_ALL`.
