# SAP RFC on the self-hosted server

Several admin, warehouse, sales and maintenance functions call SAP through RFC (`node-rfc`, `srv/integration/s4hana/RfcClient.js`).
`node-rfc` is a native addon and needs the proprietary SAP NW RFC SDK. SAP has declared `node-rfc` unsupported
(github.com/SAP/node-rfc/issues/329), so prefer an OData service where SAP offers one.

---

## 1. SAP NW RFC SDK

- The SDK is licensed SAP software. It is never in Git, npm or the image. `node-rfc` is an `optionalDependency`, so machines without the
  SDK can still run `npm ci`.
- The production stack mounts it read-only from the host: "Standalone stack" in [`docker.md`](docker.md), and `docker-compose.yml`.
- Without the SDK, `RfcClient.isAvailable()` returns `false`, `/health/dependencies` reports `rfcSdk: "DOWN"`, and every RFC function
  answers 503. OData functions keep working.

## 2. Connection settings

`RfcClient.connectionParams` reads `S4_DESTINATION_URL` (host name), `S4_RFC_SYSNR`, `S4_CLIENT`, `S4_USERNAME` and `S4_PASSWORD`. A user
request runs with the signed-in user's own SAP user and password; only the documented exceptions run as the connection user
([ARCHITECTURE.md](../architecture/ARCHITECTURE.md), section 6.1). Passwords never appear in logs or error messages. `S4_RFC_TRACE` is off by default.

---

## 3. SAP ABAP Backend RFC Authorization Matrix

To establish production least-privilege security, the SAP connection user (`S4_USERNAME`) must be assigned a role with the following authorizations:

### 1. `S_RFC` (RFC Execution Authorization)
- `ACTVT`: `16` (Execute)
- `RFC_TYPE`: `FUGR` (Function Group)
- `RFC_NAME`:
  - `SDST`: `RFC_READ_TABLE` (Read-only table queries)
  - `RFC1`: `RFC_GET_FUNCTION_INTERFACE` (Function metadata lookup)
  - `THFB`: `TH_SERVER_LIST` (Active application server listing)
  - `RSLG`: `RSLG_READ_SLG` (System Log / SM21)
  - `RSAU_LOG`: `RSAU_API_GET_LOG_DATA` (Security Audit Log / SM20)
  - `SU01`, `USER`: `BAPI_USER_GET_DETAIL`, `BAPI_USER_GETLIST`, `BAPI_USER_LOCK`, `BAPI_USER_UNLOCK` (User administration)
  - `BAPI`: `BAPI_TRANSACTION_COMMIT`, `BAPI_TRANSACTION_ROLLBACK` (Transaction boundaries)
  - `V55K`: `BAPI_INB_DELIVERY_CONFIRM_DEC` — **no longer called** since the Goods Receipt feature was removed on 2026-11-21. **The group name `V55K` is wrong for the connected system:** `ENLFDIR` shows the module in function group `V50I` (see "Verified on the dev sandbox" below).
  - `HU_BAPI`: `BAPI_HU_CREATE`, `BAPI_HU_PACK`, `BAPI_HU_UNPACK`, `BAPI_HU_DELETE` (Handling Unit management)

#### Verified on the dev sandbox (client 220), 2026-11-21, READ-ONLY (`RFC_READ_TABLE` on `ENLFDIR`, `TFDIR`, `USOBX_C`)

The function-group names in the list above were written from documentation and several do not match the connected system. For `S_RFC` with `RFC_TYPE = FUGR`, the group is what counts:

| Function module(s) the code calls | Function group on the system | Listed above as |
| --- | --- | --- |
| `RFC_READ_TABLE` | `SDTX` | `SDST` |
| `RFC_GET_FUNCTION_INTERFACE` | `RFC1` | `RFC1` |
| `TH_SERVER_LIST` | `THFB` | `THFB` |
| `RSLG_READ_SLG` | `RSLG` | `RSLG` |
| `RSAU_API_GET_LOG_DATA` | `RSAU_LOG` | `RSAU_LOG` |
| `BAPI_USER_GETLIST`, `BAPI_USER_GET_DETAIL`, `BAPI_USER_LOCK`, `BAPI_USER_UNLOCK` | `SU_USER` | `SU01`, `USER` |
| `BAPI_TRANSACTION_COMMIT`, `BAPI_TRANSACTION_ROLLBACK` | `BAPT` | `BAPI` |
| `BAPI_HU_CREATE`, `BAPI_HU_PACK`, `BAPI_HU_UNPACK`, `BAPI_HU_DELETE` | `HU_BASIC_BAPIS` | `HU_BAPI` |
| `BAPI_INQUIRY_CREATEFROMDATA2` | `2030` | not listed |
| `BAPI_CUSTOMERRETURN_CREATE` | `2102` | not listed |
| `Z_MM_QUAR_LABEL_PDF` | `ZMM_QUAR_LABEL` | not listed |
| `Z_MM_MIB_LABEL_PDF` | no `ENLFDIR` row: the module does not exist on this system | not listed |
| `BAPI_INB_DELIVERY_CONFIRM_DEC` (removed feature) | `V50I` | `V55K` |

**Authorization to review for withdrawal (Goods Receipt removed):**

- `S_RFC`: `ACTVT = 16`, `RFC_TYPE = FUGR`, `RFC_NAME = V50I` — or, if the role grants by module, `RFC_TYPE = FUNC`, `RFC_NAME = BAPI_INB_DELIVERY_CONFIRM_DEC`. SAP's check-indicator data (`USOBX_C`) lists only `S_RFC` for this module. No function module the remaining code calls is in `V50I`, so withdrawing it does not affect another feature of this application.
- `S_TABU_NAM` / `S_TABU_DIS`, `ACTVT = 03`: table `LIKP` was read only by the removed code. `LIPS` (outbound delivery), `MATDOC` (quarantine labels), `VEKP` and `VEPO` (handling units) are still read and must stay.
- OData start authorization (`S_SERVICE`) for `MMIM_GR4PO_DL_SRV` and `LO_BM_BATCH_SRV`: no remaining code calls these services. The exact `S_SERVICE` values (service hash) were **not read** and are Not verified.
- Business authorizations checked inside the delivery-confirm BAPI (delivery, goods movement, plant, storage location) are **Not verified**: they are not in `USOBX_C` for the module and were not traced. Review the technical user's role for goods-movement objects that no remaining function needs.

Which role the technical user actually has was not read. Nothing was changed in SAP.

### 2. `S_TABU_DIS` / `S_TABU_NAM` (Table Access for RFC_READ_TABLE)
- `ACTVT`: `03` (Display)
- Tables allowed:
  - System/Tenant: `T000`
  - Warehouse/Logistics: `LTAK`, `LTAP`, `MAKT`, `AFPO`, `VEKP`, `VEPO`
  - Sales/Customer: `KNVV`, `T001W`
  - Customer return through the BAPI route: `VBAK`, `VBAP`, `VBRK`, `VBRP`, `PRCD_ELEMENTS` (reference price and read-back; whether normal users have them is **not verified**)
  - User/Security: `USH02`, `USR02`

### 3. `S_ADMI_FCD` (System Administrative Functions)
- `SYSL`: Required for SM21 System Log reads (`RSLG_READ_SLG`)
- `AUDD`: Required for SM20 Security Audit Log reads (`RSAU_API_GET_LOG_DATA`)

---

## 4. Connection Lifecycle, Concurrency Limits & Timeouts

### Connection Lifecycle & SAP LUW Isolation
- **Single Calls (`call`)**: A connection is acquired, the function module is executed, and the connection is returned to the pool or closed.
- **Sessions / SAP LUW (`session`)**: SAP LUWs require that chained calls (such as `BAPI_HU_CREATE` followed by `BAPI_TRANSACTION_COMMIT`) execute on the **exact same ABAP work process and connection**. The session wrapper guarantees that the BAPI and its commit/rollback execute sequentially on the same connection.
- **Shared connection (`withSharedConnection`)**: The role sync, and the role lookup at sign-in, send all their table reads over one connection, one after the other. After a failed or timed-out read the connection is given up, and the next read opens a new one. For READ-ONLY jobs only.
- **Faulted State Isolation**: If any call inside a session throws an error, times out, or fails, no further call is sent on that connection. A direct connection is closed. A pooled one goes back through `pool.release()`, which resets the ABAP session (uncommitted work and locks are dropped) and discards a broken connection; after a timeout this waits until the running call has ended in SAP. `close()` is not possible on pooled connections: node-rfc refuses it and the connection would leak.

### Connection Pooling (`noderfc.Pool`)
- Controlled via `S4_RFC_POOL_ENABLED=true`.
- When enabled, `RfcClient` initializes `noderfc.Pool` with `low` (default 2) and `high` (default `peak_limit` or `maxConcurrent`).
- Pools are shared by every `RfcClient` built from the same settings object: one for the SAP connection user, one per signed-in SAP session (closed at logout).
- Connection acquisition is guarded by `withTimeout` to prevent indefinite blocking under connection starvation.

### Concurrency Throttling & Wait Queue
- Controlled via `S4_RFC_MAX_CONCURRENT` (default 10), for the whole process: every `RfcClient` built from the same
  settings object (in the app, `process.env`) shares one limit and one queue (since 2026-12-11; before, each client
  instance had its own).
- When active RFC sessions reach `maxConcurrent`, incoming callers enter an asynchronous FIFO wait queue.
- As running sessions complete, the queue head is dispatched immediately.
- If queue wait exceeds `timeoutMs`, the request fails fast with status 503 (`RFC concurrency limit reached (...) and wait queue timed out`).

### RFC Call Timeout
- Controlled via `S4_RFC_TIMEOUT_MS` (default 30,000 ms, aligned with `S4HttpClient`).
- Protects both individual function module invocations and overall sessions against network hangs or frozen ABAP dialog work processes.

---

## 5. Checks

Without SAP:
```sh
npx jest test/unit/rfcClientTimeout.test.js test/unit/rfcClientTableReadRefusal.test.js test/unit/networkSafety.test.js
```

After a deployment:
```sh
npm run check:connectivity
```

READ-ONLY probe of a live SAP system (reads `T000`; needs the SDK and the connection settings):
```sh
ALLOW_LIVE_SAP_TOOLS=1 node tools/rfc-preflight.js --allow-live-sap
```
Result classes: `sdk` (library not loadable), `config` (setting missing), `auth` (SAP refused the logon), `network` (host not reachable),
`client` (client not in `T000`), `ok`.

**Role sync needs RFC.** The derivation of roles from SAP (`USR02`, `AGR_USERS`, `AGR_AGRS`, `UST04`, `AGR_1251`, `AGR_TCODES`, `AGR_1252`) works
only with the SDK. The HTTP fallback (`/iwfnd/USERSERVICE`) has no lock, validity or authorization data and is refused for automatic
role grants in production (`RFC_REQUIRED_FOR_AUTO_GRANTS`).
