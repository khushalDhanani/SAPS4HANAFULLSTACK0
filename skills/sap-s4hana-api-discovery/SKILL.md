---
name: sap-s4hana-api-discovery
description: >
  Discover and verify SAP S/4HANA OData or RFC capabilities before changing
  integrations, especially create, update, post, and delete flows. Use for
  srv/integration/s4hana/, SAP metadata, service catalogs, live SAP checks, and
  business API selection. Holds the full non-negotiable SAP API Discovery protocol, its
  Definition of Done, and the creatable-services workbook steps that AGENTS.md summarizes.
  CAP and UI5 MCP documentation does not define SAP contracts.
paths:
  - "srv/integration/s4hana/**"
  - "docs/*metadata*/**"
  - "tools/*sap*"
---

# SAP S/4HANA API Discovery

Prove the backend service contract before designing or changing application calls.
This skill holds the full SAP API Discovery protocol below; `AGENTS.md` keeps its mandatory
summary. Both apply; where one is more specific, follow the stricter rule.

## Workflow

1. **Trace the requested business operation.** Identify the CAP endpoint and adapter
   involved. Record the business object and whether the task is read-only or transactional.
2. **Identify the actual SAP API.** Use project metadata/discovery evidence and the target
   SAP system. Do not select an API from its name or from a similar read service.
3. **Inspect the contract.** For OData, inspect the exact service `$metadata`; verify the
   EntitySet, EntityType, navigation properties, operations, and relevant fields. For RFC,
   verify the callable function/module signature and behavior from authoritative system
   evidence. Record service URL and SAP client only in approved project documentation,
   never credentials or service keys.
4. **Verify authorization and connectivity.** Check the connection settings, authentication and SAP
   authorizations of the target. Prefer a safe,
   read-only live request. Never bypass authorization, CSRF, certificate, or destination
   controls.
5. **Prove transactional capability before implementation.** Metadata or implementation
   evidence must show the operation is supported. For a create flow, follow the protocol below:
   make the minimal real SAP request, confirm SAP's generated identifier, and read the
   persisted object back from SAP before implementing the UI flow. For multi-step objects,
   verify each required persistence step and the complete read-back.
6. **Report evidence and gaps.** Separate confirmed facts from inference and unknowns.
   If the service contract or safe live proof is unavailable, stop the dependent
   implementation and state precisely what could not be verified.

## Boundaries

- Use cds-mcp and ui5-mcp only for their CAP and UI5 framework domains. They are not
  sources for SAP OData or RFC contracts.
- Do not invent service names, entity sets, navigation properties, payload fields, BAPIs,
  T-codes, or backend messages.
- Do not treat GET support, an active service, or local/mock persistence as proof of SAP
  create capability or persistence.
- Never expose SAP credentials or destination details to browser code.

## SAP API Discovery — Non-Negotiable Protocol (full text, moved from AGENTS.md)

Before implementing or modifying ANY SAP create/update/post/delete transaction, the agent MUST first discover and prove the real SAP backend capability.

### Required workflow

```text
Inspect SAP → Verify Metadata → Verify Operation → Test Live SAP → Implement → Validate
```

1. **NEVER assume from service names**
   Do NOT assume that a service such as `*_FS_SRV`, `*_WL_SRV`, Object Page service, List Report service, or Catalog service supports CREATE/POST simply because it supports READ/GET. A read service is NOT automatically a transactional/create API.

2. **Inspect the actual SAP service**
   Before writing frontend/backend application code:
   - Identify the exact OData service.
   - Inspect its `$metadata`.
   - Identify the actual EntitySet, EntityType, and NavigationProperty.
   - Determine whether CREATE/UPDATE/DELETE is actually supported.
   - Do not invent entity names or navigation properties.
   - Do not copy a GET `$expand` structure and assume it is valid for POST/deep insert.

3. **Search for the real SAP business API**
   If the requested operation is not supported by the initially discovered service:
   - Search the actual SAP system for an appropriate API/service.
   - Check the relevant SAP business object/API, `/IWFND/MAINT_SERVICE`, and service implementation.
   - Check SAP Gateway metadata and backend implementation.
   - Check whether the API is read-only or transactional.
   - Do NOT randomly enable services until the correct API is identified.

4. **Prove CREATE directly against SAP**
   Before implementing the UI Create flow, and only after explicit authorization for the target environment and test data, perform a minimal real SAP POST:
   ```text
   POST Header → Verify HTTP success → Verify SAP-generated document number → Read document back from SAP
   ```
   A successful HTTP response alone is not sufficient. The document MUST actually exist in SAP.

5. **Multi-step SAP transactions**
   If the SAP business object requires sequential creation, implement the actual proven sequence:
   ```text
   Header CREATE → Confirm SAP document number → Item CREATE → Confirm item persistence → Pricing CREATE → Confirm pricing persistence → Read back complete document
   ```
   Do not report the operation as successfully completed until all required SAP operations succeed.

6. **NEVER use local/mock persistence as a substitute**
   For SAP transactional features: Frontend/local state ≠ SAP persistence.
   Do NOT:
   - fake a successful creation;
   - insert a local record and call it SAP-created;
   - generate a fake document number;
   - store the document only in frontend/backend local state;
   - return success when SAP did not persist the document.
   The final validation MUST read the created document back from SAP.

7. **Error classification**
   When SAP rejects a request, identify the actual layer before changing code:
   - `404 / URI_NOT_MATCHING` → Wrong service/entity/navigation path or metadata mismatch.
   - `405` → Operation may not be supported (e.g. `CX_SADL_ENTITY_CUD_DISABLED`).
   - `501 CREATE_ENTITY not implemented` → Backend DPC CREATE implementation is missing.
   - `403` → Authorization / CSRF / permission issue.
   - `500` → Backend/business/configuration/application error.
   Do not respond to every failure with "activate the service."

8. **Protect existing working functionality**
   If listing, Object Page, item, pricing, or other READ functionality already works:
   - DO NOT replace or modify it unnecessarily.
   - Separate READ capability from CREATE capability.
   - Investigate the failing operation independently.

9. **No assumptions**
   The agent MUST NOT assume:
   - an Object Page service supports POST;
   - a navigation property supports deep insert;
   - GET and POST use the same URL;
   - a Catalog Service is a transactional API;
   - an SAP business object has a single OData POST;
   - local success means SAP success;
   - a service being active means CREATE is implemented.
   Every such capability must be verified from the actual SAP metadata, implementation, or live SAP test.

10. **Reject placeholder input** and 11. **Strict write-gate**: both apply exactly as written in
    `AGENTS.md` › "Approval gates" and "Evidence and uncertainty" (always loaded), to every SAP call.

### Definition of Done

A SAP Create feature is NOT complete until:
1. Actual SAP API/service identified.
2. `$metadata` inspected.
3. EntitySet verified.
4. Relevant navigation properties verified.
5. CREATE capability verified.
6. Real SAP POST tested with explicit authorization for the target environment and data scope.
7. SAP-generated document number confirmed, when the API generates one.
8. Every component actually required by the verified business object/API contract (such as items or pricing) is persisted and confirmed.
9. Document read back directly from SAP.
10. Frontend displays the SAP-persisted result.
11. No mock/local-only persistence is used.
12. Existing READ/list/detail functionality remains working.
13. Tests and validation pass.

If the agent cannot prove the SAP backend capability, STOP implementation and report exactly what SAP capability is missing. Do not invent an API, payload, endpoint, navigation property, or local workaround.

## Creatable-services workbook (`docs/sap-metadata-reference/creatable-services.xlsx`)

`docs/sap-metadata-reference/creatable-services.xlsx` is the single reference for which SAP OData services are creatable (Summary, All, one sheet per module).
It is generated — never hand-edit it. Whenever service/creatable findings change:

1. If there is no current `catalog-audit.csv`: `tools/refresh-catalog.sh`, then `tools/audit-catalog.sh` (both READ-ONLY, both need `ALLOW_LIVE_SAP_TOOLS=1`)
2. `ALLOW_LIVE_SAP_TOOLS=1 python3 tools/find-creatable.py --allow-live-sap` — explicitly opt in to re-scan live `$metadata` (GET only) → `catalog-creatable.csv`
3. `python3 tools/build-creatable-xlsx.py` — rebuild the workbook
4. Wrong module for a service → add it to `OVERRIDES` (or adjust `RULES`) in `tools/build-creatable-xlsx.py`, then rebuild.
