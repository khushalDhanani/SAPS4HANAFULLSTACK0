# Documentation index

Every document under `docs/`, its status, and when to read it. Add, move or remove a row in the same change as the document.

**Status:** **Current** = describes the running system or a rule in force. **Reference** = evidence or findings of a stated date; check before relying on it. **Open** = waits for a decision or for work outside this repository. **Proposed** = planning, not the running system. **Frozen** = BTP only, not the production target (ADR-0005). **Historical** = superseded, shelved or closed.

## Start here

| Document | Status | Read when |
| --- | --- | --- |
| [ARCHITECTURE.md](architecture/ARCHITECTURE.md) | Current | Before any change that crosses a layer, and to learn the system |
| [STANDARD.md](architecture/STANDARD.md) | Current | Before UI5 forms, dialogs, Object Pages, or CAP/S4 adapters |
| [e2e-coverage-matrix.md](e2e-coverage-matrix.md) | Current | You add, rename or remove a route, or change E2E evidence |
| [service-map.md](service-map.md) | Reference (2026-09-18) | You need the SAP service behind a screen |

## Architecture and sign-in

| Document | Status | Read when |
| --- | --- | --- |
| [sign-in-and-roles.md](architecture/sign-in-and-roles.md) | Current | You change login, sessions or role mapping |
| [sap-user-role-sync.md](architecture/sap-user-role-sync.md) | Current | You change the SAP user and role sync |
| [authentication-middleware-ordering.md](architecture/authentication-middleware-ordering.md) | Current | You change middleware order in `server.js` |
| [frontend-authentication-storage.md](architecture/frontend-authentication-storage.md) | Current | You change what the browser stores about a session |
| [sap-s4hana-2024-standard-baseline.md](architecture/sap-s4hana-2024-standard-baseline.md) | Reference (2026-12-10) | You compare a flow with the SAP standard |
| [sap-functional-gap-analysis-stage3.md](architecture/sap-functional-gap-analysis-stage3.md) | Reference (2026-12-10) | You look up a functional gap ID |
| [sap-remediation-plan-stage4.md](architecture/sap-remediation-plan-stage4.md) | Proposed | You plan work on a Stage 3 gap |

## Decisions

| Document | Status | Read when |
| --- | --- | --- |
| [ADR-0001](decisions/ADR-0001-s4-centric-integration-facade.md) | Accepted, partly superseded by ADR-0002 | You ask why SAP is the system of record |
| [ADR-0002](decisions/ADR-0002-application-data-classes.md) | Accepted | Before storing, copying or purging any data |
| [ADR-0005](decisions/ADR-0005-self-hosted-production-btp-frozen.md) | Accepted | Before deployment, runtime mode or BTP file changes |
| [goods-receipt-database-cleanup-plan.md](decisions/goods-receipt-database-cleanup-plan.md) | Open | You clean up the removed Goods Receipt table |
| [sap-only-persistence-migration.md](decisions/sap-only-persistence-migration.md) | Historical (superseded by ADR-0002) | You ask why the app database stays |

## Architecture proposals (not the running system)

| Document | Status | Read when |
| --- | --- | --- |
| [ARCHITECTURAL_DECISION_RECORDS.md](architecture/transformation/ARCHITECTURAL_DECISION_RECORDS.md) | Proposed, except 0005 and 0008 (accepted) | You look up a proposed ADR, or ADR-0008 |
| [ARCHITECTURAL_GAP_REGISTER.md](architecture/transformation/ARCHITECTURAL_GAP_REGISTER.md) | Proposed (baseline 2026-12-11) | You look up a G-xx gap |
| [ARCHITECTURE_CURRENT_STATE.md](architecture/transformation/ARCHITECTURE_CURRENT_STATE.md) | Historical snapshot (2026-12-11) | You need the assessment behind the proposals |
| [ARCHITECTURE_TARGET_STATE.md](architecture/transformation/ARCHITECTURE_TARGET_STATE.md) | Proposed | You discuss the target architecture |
| [ARCHITECTURE_MIGRATION_ROADMAP.md](architecture/transformation/ARCHITECTURE_MIGRATION_ROADMAP.md) | Proposed | You plan a migration step |
| [ENTERPRISE_DOMAIN_BOUNDARY_DESIGN.md](architecture/transformation/ENTERPRISE_DOMAIN_BOUNDARY_DESIGN.md) | Proposed | You discuss module boundaries |
| [ENTERPRISE_RBAC_TARGET_ARCHITECTURE.md](architecture/transformation/ENTERPRISE_RBAC_TARGET_ARCHITECTURE.md) | Proposed | You discuss the target role model |
| [PERSISTENCE_OWNERSHIP_ARCHITECTURE.md](architecture/transformation/PERSISTENCE_OWNERSHIP_ARCHITECTURE.md) | Proposed | You discuss who owns which data |
| [SAP_INTEGRATION_TARGET_ARCHITECTURE.md](architecture/transformation/SAP_INTEGRATION_TARGET_ARCHITECTURE.md) | Proposed | You discuss OData and RFC channel policy |
| [SELF_HOSTED_DEPLOYMENT_ARCHITECTURE.md](architecture/transformation/SELF_HOSTED_DEPLOYMENT_ARCHITECTURE.md) | Proposed | You discuss the target deployment |

## Deployment and operations

| Document | Status | Read when |
| --- | --- | --- |
| [deployment/docker.md](deployment/docker.md) | Current (its `qa`/`prod` profiles: Frozen) | Before branch, backup, update or deployment work |
| [DOCKER.md](DOCKER.md) | Current | You need the short Docker commands |
| [deployment/postgresql.md](deployment/postgresql.md) | Current | Before a schema change or database work |
| [deployment/sapserver-update-checklist.md](deployment/sapserver-update-checklist.md) | Current | You update `sapserver` |
| [deployment/rfc-production-readiness.md](deployment/rfc-production-readiness.md) | Current | You work on the RFC SDK or RFC authorizations |
| [deployment/saps4hana-session-loss-on-deploy-2026-12-19.md](deployment/saps4hana-session-loss-on-deploy-2026-12-19.md) | Reference (2026-12-19) | You change session persistence or deploy behavior |
| [deployment/cf-native-rfc-runtime-proof.md](deployment/cf-native-rfc-runtime-proof.md) | Frozen | You ask about RFC on Cloud Foundry |
| [runbooks/rollback-and-reconciliation.md](runbooks/rollback-and-reconciliation.md) | Frozen, except 5.2 and 6.7 | An SAP write is unresolved, or the database must be restored |
| [release-evidence-checklist.md](release-evidence-checklist.md) | Reference | You collect evidence for a release |

## SAP services and data

| Document | Status | Read when |
| --- | --- | --- |
| [sd-creatable-services.md](sd-creatable-services.md) | Reference (corrected 2026-11-03) | You look for an SD create service |
| [creatable-services-classification.md](creatable-services-classification.md) | Historical | You ask how the workbook was classified |
| [creatable_services_report.md](creatable_services_report.md) | Historical (2026-09-23) | You need the old metadata scan |
| [sales-contract-service-findings.md](sales-contract-service-findings.md) | Reference (2026-09-22) | You consider creating sales contracts |
| [delivery-verification.md](delivery-verification.md) | Reference (2026-09-19) | You ask what data was behind a service |
| [data-lineage-audit.md](data-lineage-audit.md) | Reference (2026-09-21) | You trace where a shown value comes from |
| [no-assumed-data-changes.md](no-assumed-data-changes.md) | Reference (2026-09-21) | You replace an assumed value |
| [sap-test-classification.md](sap-test-classification.md) | Current | You decide whether a test may touch SAP |
| [ticket-gateway-remediation-ds4.md](ticket-gateway-remediation-ds4.md) | Reference (2026-09-18) | A Gateway service does not answer |
| [incoterms-create-post-alias-runbook.md](incoterms-create-post-alias-runbook.md) | Open (Basis) | Basis has created the service alias |
| [sap-customizing/L3866-reproduction.md](sap-customizing/L3866-reproduction.md) | Open | Error L3 866 is investigated |
| [sap-customizing/T319A-W01-Z007.md](sap-customizing/T319A-W01-Z007.md) | Reference | You check packaging customizing in W01 |

## Warehouse, labels and ABAP

| Document | Status | Read when |
| --- | --- | --- |
| [label/zquar-4x6-same-label.md](label/zquar-4x6-same-label.md) | Closed 2026-12-18, label in use | You change the 4 x 6 quarantine label |
| [label/zquar-current-layout.md](label/zquar-current-layout.md) | Reference (2026-10-27) | You need the original label layout |
| [zquaran-pdf-wrapper.md](zquaran-pdf-wrapper.md) | Proposed | You consider the ZQUARAN PDF from SAP |
| [mib-pdf-wrapper.md](mib-pdf-wrapper.md) | Proposed | You consider the MIB sticker PDF from SAP |
| [abap/zmm_af_017_4x6-spec.md](abap/zmm_af_017_4x6-spec.md) | Historical (shelved 2026-12-11) | You need facts about form `ZMM_AF_017` |
| [abap/SAP_SYSLOG_DISCOVERY.md](abap/SAP_SYSLOG_DISCOVERY.md) | Reference (2026-11-17) | You change SM20 or SM21 log reading |
| [abap/system-metadata.md](abap/system-metadata.md) | Reference | You need DDIC fields already read from SAP |
| [abap/status-codes.md](abap/status-codes.md) | Historical (its JS file `srv/common/wmStatus.js` no longer exists) | You read the ABAP reservation objects |
| [abap/consultant-handover.md](abap/consultant-handover.md) | Reference | You work with the WM consultant on W01 |
| [abap/mismatched-trs.md](abap/mismatched-trs.md) | Reference | Before anyone processes TR 757, 760 or 823 |
| [abap/test-runbook.md](abap/test-runbook.md) | Reference | A movement 201 test is witnessed |

## Audits and reviews

| Document | Status | Read when |
| --- | --- | --- |
| [audits/full-skill-scan-2026-12-25.md](audits/full-skill-scan-2026-12-25.md) | Open | You plan fixes from the full project scan |
| [audits/f24-connection-user-minimum-role-2026-12-08.md](audits/f24-connection-user-minimum-role-2026-12-08.md) | Open (SAP Basis) | `SAP_ALL` is removed from the connection user |
| [audits/development-readiness-2026-12-18.md](audits/development-readiness-2026-12-18.md) | Reference (2026-12-18) | You assess production readiness |
| [audits/rbac-security-audit-2026-12-08.md](audits/rbac-security-audit-2026-12-08.md) | Reference (2026-12-08) | You look up finding F1 to F24 |
| [audits/f4-f8-scope-and-viewer-options-2026-12-08.md](audits/f4-f8-scope-and-viewer-options-2026-12-08.md) | Reference, decided 2026-12-08 | You change plant scope or the Viewer role |
| [audits/roles-rights-inventory.md](audits/roles-rights-inventory.md) | Reference (2026-12-05) | You trace a role to its rights |
| [audits/roles-rights-assignment-comparison.md](audits/roles-rights-assignment-comparison.md) | Open (blocked) | You compare real user assignments |
| [audits/SCAN_REPORT.md](audits/SCAN_REPORT.md) | Historical (2026-11-20) | You need the old file size report |
| [EGM reviews](../egm-reviews/README.md) | Current | You start or resolve a document review |

## Collections

| Folder | Status | Read when |
| --- | --- | --- |
| [archive/](archive/) | Historical | You need old `WORKSTATUS.md` logs or removed features |
| [evidence/](evidence/) | Reference | You need raw read-only SAP evidence |

## Where new files go

| File type | Folder |
| --- | --- |
| Architecture and standards | `docs/architecture/` (proposals: `transformation/`) |
| ADRs (`ADR-XXXX-*.md`) and dated decision plans | `docs/decisions/` |
| Audits and scan reports | `docs/audits/` |
| ABAP specs and SAP discovery | `docs/abap/` |
| Deployment guides, runbooks | `docs/deployment/`, `docs/runbooks/` |
| SAP metadata and workbooks | `docs/sap-metadata-reference/` |
| Raw evidence, by date | `docs/evidence/<date>/` |
| Superseded documents (never delete; add a superseded banner) | `docs/archive/` |
| EGM review reports | `egm-reviews/<topic>/` |
| Scripts and tools | `tools/<domain>/`; one-off scripts `tools/archive/` |
| Jest tests | `test/unit/<module>/`, `test/integration/`, `test/postgres/`, `test/a11y/`, `test/performance/`, `test/smoke/` |
| Test helpers | `test/support/`, `test/fixtures/`, `test/mocks/` |
| Browser tests (`*.e2e.js` only) | `test/e2e/` |

These existing places stay but take no new files: documents directly in `docs/`; `docs/api/`, `docs/contract-metadata/`, `docs/delivery-metadata/`, `docs/label/`, `docs/quotation-metadata/`, `docs/sap-customizing/`, `docs/wm-discovery/`; scripts directly in `tools/`.
