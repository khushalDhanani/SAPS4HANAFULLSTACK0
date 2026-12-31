# Documentation index

Every document under `docs/`, its status, and when to read it. Add, move or remove a row in the same change as the document.

**Status:** **Current** = describes the running system or a rule in force. **Reference** = evidence or findings of a stated date; check before relying on it. **Open** = waits for a decision or for work outside this repository. **Proposed** = planning, not the running system.

Superseded documents are deleted, not archived: Git history keeps them.

## Start here

| Document | Status | Read when |
| --- | --- | --- |
| [ARCHITECTURE.md](architecture/ARCHITECTURE.md) | Current | Before any change that crosses a layer, and to learn the system |
| [STANDARD.md](architecture/STANDARD.md) | Current | Before UI5 forms, dialogs, Object Pages, or CAP/S4 adapters |
| [e2e-coverage-matrix.md](e2e-coverage-matrix.md) | Current | You add, rename or remove a route, or change E2E evidence |

## Architecture and sign-in

| Document | Status | Read when |
| --- | --- | --- |
| [sign-in-and-roles.md](architecture/sign-in-and-roles.md) | Current | You change login, sessions or role mapping |
| [sap-user-role-sync.md](architecture/sap-user-role-sync.md) | Current | You change the SAP user and role sync |
| [authentication-middleware-ordering.md](architecture/authentication-middleware-ordering.md) | Current | You change middleware order in `server.js` |
| [frontend-authentication-storage.md](architecture/frontend-authentication-storage.md) | Current | You change what the browser stores about a session |

## Decisions

| Document | Status | Read when |
| --- | --- | --- |
| [ADR-0001](decisions/ADR-0001-s4-centric-integration-facade.md) | Accepted, partly superseded by ADR-0002 | You ask why SAP is the system of record |
| [ADR-0002](decisions/ADR-0002-application-data-classes.md) | Accepted | Before storing, copying or purging any data |
| [ADR-0005](decisions/ADR-0005-self-hosted-production.md) | Accepted | Before deployment or runtime mode changes |
| [ADR-0008](decisions/ADR-0008-sap-write-attempts.md) | Accepted | Before you change how an SAP write is recorded or repeated |
| [ADR-0009](decisions/ADR-0009-deployment-without-interruption.md) | Accepted | Before you change the deployment, the two backend places or the session store |
| [pm-input-automation-assessment-2026-12-31.md](decisions/pm-input-automation-assessment-2026-12-31.md) | P1 built, rest proposed | You plan auto-fill, defaults or value proposals on the PM screens |
| [requisition-approval-workflow-setup-2026-12-31.md](decisions/requisition-approval-workflow-setup-2026-12-31.md) | Open (SAP team) | You set up or test the approval email for purchase requisitions |

## Deployment and operations

| Document | Status | Read when |
| --- | --- | --- |
| [deployment/docker.md](deployment/docker.md) | Current | Before branch, backup, update or deployment work |
| [DOCKER.md](DOCKER.md) | Current | You need the short Docker commands |
| [deployment/postgresql.md](deployment/postgresql.md) | Current | Before a schema change or database work |
| [deployment/rfc-production-readiness.md](deployment/rfc-production-readiness.md) | Current | You work on the RFC SDK or RFC authorizations |
| [deployment/saps4hana-session-loss-on-deploy-2026-12-19.md](deployment/saps4hana-session-loss-on-deploy-2026-12-19.md) | Reference (2026-12-19) | You change session persistence or deploy behavior |
| [runbooks/unresolved-sap-writes.md](runbooks/unresolved-sap-writes.md) | Current | An SAP write attempt is `UNCERTAIN` or `PENDING` |
| [deployment/sap-connection-user-role.md](deployment/sap-connection-user-role.md) | Open (SAP Basis) | `SAP_ALL` is removed from the connection user |

## SAP services and data

| Document | Status | Read when |
| --- | --- | --- |
| [sap-test-classification.md](sap-test-classification.md) | Current | You decide whether a test may touch SAP |
| [sap-customizing/L3866-reproduction.md](sap-customizing/L3866-reproduction.md) | Open | Error L3 866 is investigated |
| [sap-customizing/T319A-W01-Z007.md](sap-customizing/T319A-W01-Z007.md) | Reference | You check packaging customizing in W01 |

## Warehouse, labels and ABAP

| Document | Status | Read when |
| --- | --- | --- |
| [label/zquar-4x6-same-label.md](label/zquar-4x6-same-label.md) | Closed 2026-12-18, label in use | You change the 4 x 6 quarantine label |
| [label/zquar-current-layout.md](label/zquar-current-layout.md) | Reference (2026-10-27) | You need the original label layout |
| [zquaran-pdf-wrapper.md](zquaran-pdf-wrapper.md) | Proposed | You consider the ZQUARAN PDF from SAP |
| [mib-pdf-wrapper.md](mib-pdf-wrapper.md) | Proposed | You consider the MIB sticker PDF from SAP |
| [abap/system-metadata.md](abap/system-metadata.md) | Reference | You need DDIC fields already read from SAP |

## Reviews

| Document | Status | Read when |
| --- | --- | --- |
| [EGM reviews](../egm-reviews/README.md) | Current | You start or resolve a document review |
| [EGM_OPEN_FINDINGS_2026-12-15.md](../egm-reviews/EGM_OPEN_FINDINGS_2026-12-15.md) | Open | You close one of its findings |
| [BROWSER_CHECK_2026-12-28.md](../egm-reviews/BROWSER_CHECK_2026-12-28.md) | Open | You fix a fault from the screen check on the server |

## Where new files go

| File type | Folder |
| --- | --- |
| Architecture and standards | `docs/architecture/` |
| ADRs (`ADR-XXXX-*.md`) and dated decision plans | `docs/decisions/` |
| ABAP specs and SAP discovery | `docs/abap/` |
| Deployment guides, runbooks | `docs/deployment/`, `docs/runbooks/` |
| SAP metadata and workbooks | `docs/sap-metadata-reference/` |
| Raw evidence, audits and scan reports | Not committed; put the result in `WORKSTATUS.md` or in the document it supports |
| Superseded documents | Delete them; Git history keeps them |
| EGM review reports | `egm-reviews/<topic>/` |
| Scripts and tools | `tools/<domain>/`; one-off scripts stay outside the repository |
| Jest tests | `test/unit/<module>/`, `test/integration/`, `test/postgres/`, `test/a11y/`, `test/performance/`, `test/smoke/` |
| Test helpers | `test/support/`, `test/fixtures/`, `test/mocks/` |
| Browser tests (`*.e2e.js` only) | `test/e2e/` |

These existing places stay but take no new files: documents directly in `docs/`; `docs/label/`, `docs/sap-customizing/`; scripts directly in `tools/`.
