---
name: bank-integration
description: >
  Design, implement, or review Bank Integration Dashboard features in this SAP CAP,
  SAPUI5, and S/4HANA full-stack repository. Use for bank statement status, payment run
  monitoring, reconciliation KPI cards, exception drill-downs, or integrating bank/treasury
  APIs via CAP and S/4HANA. Always pair with sap-s4hana-api-discovery before coding any
  SAP bank contract.
---

# Bank Integration Dashboard Playbook

Follow `AGENTS.md` and `docs/architecture/STANDARD.md` at all times. This skill never
defines SAP S/4HANA OData/RFC contracts or bank file specifications.

## 1. Verify Contracts First (Non-Negotiable)

- Before writing any SAP bank, payment, treasury, or statement integration code, read
  and execute `skills/sap-s4hana-api-discovery/SKILL.md`.
- Confirm exact SAP service name, `$metadata`, entity sets, operations, auth, and
  read-only vs write behavior. Never invent bank statement formats, payment statuses,
  T-codes, tables, fields, or BAPI names.
- Treat live payment/posting/reconciliation writes as requiring the user's explicit
  written "go" per call (`AGENTS.md`).

## 2. Architecture Boundaries

| Layer | Responsibility |
| --- | --- |
| `app/fiori-app/` | Read-only KPI cards, charts, exception tables, filters, and drill-down views. No credentials, persistence, or direct S/4 calls. |
| `srv/integration/s4hana/` | The only S/4HANA clients/adapters (reuse `S4HttpClient` and `RfcClient` with per-env concurrency limits and timeouts). |
| `srv/` | CAP services, authorization/scope enforcement, validation, and orchestration. |
| `db/` | App-owned persistence only (e.g., reconciliation status tracking, audit trail, idempotency keys) per `docs/decisions/ADR-0002-application-data-classes.md`. |

## 3. UI5 Dashboard Design

- Pair with `skills/ui5-best-practices-integration-cards/SKILL.md` for KPI and
  analytical status cards (`manifest.json` cards, supported chart types, clear labels).
- Pair with `skills/ui5-best-practices-accessibility/SKILL.md` for ARIA labels,
  keyboard navigation, heading hierarchy, and mobile touch target sizes (`>= 44px`).
- Use `sap.m.TableSelectDialog` for all value helps (`docs/architecture/STANDARD.md` §6),
  strip leading zeros on SAP IDs (§3), and show names alongside SAP codes (§4).
- Reuse `i18n.properties` + `i18n_en.properties` parity for every user-facing label.

## 4. Security, Privacy & Reliability

- Never log, store in clear, or expose bank account numbers, IBANs, tokens, or payment
  credentials to the browser or unmasked AI prompts (`skills/sap-ai-integration-privacy/SKILL.md`).
- Fail closed on failed reads (never show a failed bank/SAP read as "0 exceptions" or
  "all reconciled").
- Require explicit idempotency keys and read-back verification for any future write flow.
- Keep payment/bank-status queries strictly scoped to the signed-in user's authorized
  company codes/house banks.

## 5. Validation Before Reporting

Run the applicable checks from `skills/sap-test-validation/SKILL.md`:
- Unit tests for every new adapter, service handler, and controller (`<= 500` lines/file).
- `npm --prefix app/fiori-app run lint` (`ui5lint`) and `npm run lint` (`eslint`).
- `npm run scan:secrets` and `git diff --check`.
- Record exact commands, outcomes, and untested live SAP prerequisites in `WORKSTATUS.md`.
