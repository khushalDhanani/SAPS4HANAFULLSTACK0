# AI agent platform: plan

* **Author:** Repository owner, drafted with Claude Code
* **Date:** 2026-12-26
* **Status:** Draft, second version. Reviewed by seven independent reviewers on 2026-12-26. Decisions 1 and 6 are made. Not approved. No code was changed.
* **Checked against:** the code now in commit `8d94ff29` on `stable`.

Facts below come from the code unless marked **Not verified**.

## Overview

The proposal asks for a five-layer AI agent system: LangGraph, domain sub-agents, vector search, approval before SAP
writes, Redis queues and tracing. A first agent for purchase orders already exists. It has five read-only tools, saved
sessions, and an Approve / Reject step before it creates a purchase order in SAP.

This plan repairs that agent first, proves it with one domain, then adds domains and infrastructure one at a time.
Each phase ends with a check that decides whether the next one starts.

## Analysis

### Defects in the agent that exists today

These come first. LangGraph would not fix any of them.

| ID | Defect | Evidence | Effect |
| --- | --- | --- | --- |
| D1 | Approval sends the request key under the wrong name (`x-idempotency-key`) and in the wrong place (the transaction, not the request). | `srv/ai/mmAgent.js:293-296`, `srv/common/transactionAttempt.js:65`. **Tested:** with the right name in the same place, the key still does not arrive; on the request it does. | In the default `warn` mode there is no `TransactionAttempt` row, so nothing records what was sent. In `enforce` mode every approval fails. The unit test checks the wrong place and passes. |
| D2 | "SAP may have saved it" is shown and stored as `FAILED`. | `srv/ai/mmAgent.js:292-312`; the browser sets `FAILED` for every error, also a lost connection (`PurchaseOrderAiChat.js:219-223`); the error answer has no status (`srv/ai/service.js:296-300`). **Tested:** the shared `isNotConfirmed` returns false for a failed read-back of a purchase order. | The user asks again and a second purchase order is possible. |
| D3 | The card shows the model's summary and a status, not the data that will be sent. | `srv/ai/mmAgent.js:203`, `AskAIDialog.fragment.xml:110-126` | The user can approve a quantity, unit, price or supplier that differs from the summary. |
| D4 | A crash after approval leaves the proposal at `APPROVED`. | `srv/ai/mmAgent.js:272` | Nobody is told whether SAP has the document. |
| D5 | Tool results (SAP documents) are stored, sent to the provider again on later turns, and never deleted. | `srv/ai/mmAgent.js:109-120`, `:147-156`; `purgeExpiredRecords` in `srv/authorization/userRoleSync.js` | Conflicts with ADR-0002. Old data is reused without a new permission check. |
| D6 | `get_purchase_order` and `search_suppliers` send every field to the AI provider. | `srv/ai/mmTools.js:70`, `:123-125` | Wider than the owner's decision of 2026-12-17 (`docs/architecture/ARCHITECTURE.md:129`). It includes user names. |
| D7 | The credential filter rewrites the order after it was validated. | `srv/ai/mmAgent.js:175`, `srv/ai/service.js:25`. **Tested:** the item text "Basic material" becomes `[REDACTED_CREDENTIAL]`. | SAP would receive a changed text. |
| D8 | The hourly limit counts turns. A turn makes up to five provider calls. | `srv/ai/service.js:258`, `srv/ai/mmAgent.js:128` | 60 allowed requests can become 300 calls. |
| D9 | Order lists hold 10 to 25 rows without saying that more exist. | `srv/ai/mmTools.js:43-68` | Totals and "top orders" can look complete and be wrong. |
| D10 | Rejecting does not check that the row was still open. | `srv/ai/mmAgent.js:328-333` | A click race can report "rejected" for an order that was created. |

One part of the proposal is already in place. Tools call the CAP service as the signed-in user, so role and scope checks
run on every call (`server.js:219-242`). Purchase order headers have no plant field, so only items are limited by plant.

### Two agent runtimes exist

- **Node.js, committed:** a loop of at most five steps in `srv/ai/mmAgent.js`. It is the default.
- **Python sidecar, committed in `8d94ff29`:** `agent/`, `srv/ai/langgraphClient.js`, a Compose service and an internal route. Off by default.

The proposal says "do not create a separate Python microservice". The sidecar is exactly that. Keeping it also means:

- Its container receives the whole `.env` (`docker-compose.yml:184`), so it can hold the SAP and database passwords.
- Its SAP AI Core path does not configure the personal-data masking that `srv/common/aiClient.js` configures.
- Its internal tool route can be reached through the TLS proxy, which forwards every path except `/` and `/health`. The
  shared token still protects it, but the comment in `server.js` calling it "never browser-accessible" is wrong.
- Prompt, redaction rules and provider choice exist twice and will drift.
- CI has no job for its Python tests.

### Proposal compared with the repository

| Proposal | Finding | Plan |
| --- | --- | --- |
| Switch PostgreSQL to `pgvector:pg16` | The stack runs PostgreSQL **18**. Version 16 cannot open its data files. The database holds all authorizations, so sign-in would stop. | Never `pg16`. If vectors are needed, use the `pg18` tag, after a backup. |
| Vector index of `creatable-services.xlsx` | About 500 rows with exact service names. The agent can only run write actions written in code, so it never picks a service at run time. | No index. Discovery stays a development task. |
| Hybrid search | Useful for long text documents. No such question has been collected. | Phase 4, on evidence. |
| LangGraph checkpoints in PostgreSQL | The library creates its own tables. `AGENTS.md` allows schema changes only through the CDS model and `indexes.sql`. Checkpoints would also hold a second copy of the conversation. | Not used. `AgentSession`, `AgentMessage` and `AgentProposal` hold the state. |
| `interrupt()` before SAP writes | It needs checkpoints and runs the interrupted step again on resume. | Not used. The agent ends with a draft, and a person saves it. |
| `@sap-ai-sdk/langchain` | Version 2.19.2 also needs `langchain`, and `@sap-ai-sdk/orchestration` 2.19; 2.16.0 is installed. | Not used. Graph steps call `aiClient.js`, so masking, limits and provider choice stay in one place. |
| Plant scope from `config/role-scope.json` | In self-hosted mode the scope comes from the database. | Keep the existing check. Never pass scope through the prompt or graph state. |
| Dry run before approval | The code has a `TESTRUN` option only for customer returns and sales inquiries. A purchase order is created as an SAP draft and then activated, so trying it is already a write. | The normal create form validates purchase orders. Use `TESTRUN` where it exists, once proven. |
| Two-phase commit | The SAP calls used here offer no such contract. | Request key and saved outcome (`transactionAttempt.js`) and read-back in the purchase order handler. All exist. |
| Goods Receipt tool | Goods Receipt was removed from this app. | Out of scope. |
| Redis, BullMQ, several replicas | The app runs as one instance and keeps request limits and SAP passwords in memory. | Phase 5, on evidence. |
| Langfuse or Phoenix, OpenTelemetry | Traces would hold prompts and SAP data in one more store. | Start with structured logs without content. Phase 5, on evidence. |

### The write path: use the form that already exists

The first version of this plan repaired the agent's own approve-and-send path. Two reviewers independently found a
simpler way: the agent prepares a draft, "Open in form" fills the normal Create Purchase Order screen, and the user saves
there. That screen already has what the agent lacks:

- one request key per form, sent correctly (`CreatePurchaseOrder.controller.js:67-68`, `:150-153`);
- every field visible and correctable, with validation (`:125`);
- Create is blocked after an unconfirmed result (`:161-164`).

Filling a create form from another screen is an existing pattern (`CreateMaintenanceOrder.controller.js`, model
`pmPrefillOrderNotif`). This removes D1, D2, D3, D4, D7 and D10 instead of repairing them, and the agent no longer
writes to SAP at all. The cost: one more click, and the user leaves the chat. The owner chose this on 2026-12-26 (decision 6).

### Strongest argument against this plan

One agent with five tools does not need LangGraph, and a second domain may not need it either: tools are already a
simple list, and the page tells the server which domain the user is in. The plan therefore measures the loop first.

## Goals vs. Non-Goals

* **In-Scope Goals:**
  * A draft reaches SAP at most once, and the user always learns the real outcome.
  * The user sees the data that is sent, and can correct it, before saving.
  * The agent never shows data the user may not see in the app.
  * Answers are measured against a fixed set of questions before each model or prompt change.
  * New domains reuse the existing CAP services.
* **Out-of-Scope Non-Goals:**
  * SAP writes by the agent. A person saves each document.
  * A generic "call any SAP service" tool.
  * A second S/4HANA client, or any change to the frozen BTP setup.
  * Goods Receipt, unattended alerts and batch agents.

## Plan by phase

Commits, deployments and each live SAP write need their own approval from the owner.

### Phase 0: one runtime, agent off by default

The owner chose Node.js and approved this phase on 2026-12-26. It is implemented locally, not committed. Results are in
`WORKSTATUS.md`.

1. **Off switch first.** Add `AI_AGENT_ENABLED`, off unless set to `true`. Check it on the server for turn, approve and
   reject, and hide the Agent toggle when it is off. Files: `srv/common/productionGuard.js`, `srv/ai/service.js`,
   `PurchaseOrderAiWidget.js`, `AskAIDialog.fragment.xml`, `.env.example`. The browser reads the switch from the new
   route `GET /ai/agent/status`. Compose already passes `.env` on.
2. **Remove the sidecar.** Stop and remove the `saps4hana-agent` container (it was running on the development machine),
   then remove `agent/`, `srv/ai/langgraphClient.js` and its test, the Compose service, the `.env.example` keys, the
   internal route in `server.js`, and the import, runtime choice and internal handler in `srv/ai/service.js`. The files
   stay in Git history (`8d94ff29`).
3. **Do not revert that commit as a whole.** Keep `req.user = user` in `srv/ai/service.js`. Remove its change in
   `srv/ai/mmTools.js`: a test showed that CAP already passes the full HTTP context on, and the change drops the response
   object, which the "enter your SAP password again" message needs.

**Done when:** no reference to `langgraph` or `AGENT_INTERNAL_TOKEN` is left outside the work log and this plan, a test
covers the switch and the HTTP context, and the pre-report gate in `skills/sap-test-validation/SKILL.md` passes.

### Phase 1: a safe purchase order agent

| Step | Change | Main files | Test |
| --- | --- | --- | --- |
| 1.1 | "Open in form" replaces Approve and Reject. The answer carries the draft. The form applies it after its reset, marks the values as entered by the user so that late defaults do not replace them, and uses `agent-proposal-<id>` as its request key. Unknown fields are refused when the draft is made. | `srv/ai/mmAgent.js`, `PurchaseOrderAiChat.js`, `AskAIDialog.fragment.xml`, `CreatePurchaseOrder.controller.js`, both `i18n` files | Every draft value survives the late load of defaults. The same draft opened twice creates one order. |
| 1.2 | Remove the approve and reject routes. Keep the `AgentProposal` table. The draft is never rewritten; one that contains a credential is refused. | `srv/ai/mmAgent.js`, `srv/ai/service.js`, `server.js` | The routes are gone. "Basic material" stays unchanged. |
| 1.3 | Offer a draft only to users who may create purchase orders, and say so early to others. Give the model the required fields and ask for all missing values in one message. | `srv/ai/mmAgent.js` | A Viewer gets no draft. |
| 1.4 | Stop storing tool results. Keep the tool name and arguments, and read SAP again when needed. Ignore results stored earlier. | `srv/ai/mmAgent.js` | A resumed old session sends no old SAP data. |
| 1.5 | One fixed list of output fields per tool, applied after the scope check. Lists say when more rows exist. | `srv/ai/mmTools.js` | A field outside the list never reaches the provider. A user limited by purchasing group still gets the right rows. |
| 1.6 | Count every provider call. Limit the size of a tool result and the total time of a turn. | `srv/ai/service.js`, `srv/ai/mmAgent.js` | Limits stop the turn with a clear message. |
| 1.7 | Delete old agent rows, and name the tables and the exception in ADR-0002 and `ARCHITECTURE.md`. Take a backup first. | `srv/authorization/userRoleSync.js`, `retentionPurge.test.js` | Old rows go, recent rows stay, no proposal points to a missing session. |
| 1.8 | The "close" selector of the Ask AI browser test was repaired in Phase 0. Add a dry run for draft to form, and update the E2E matrix. | `verifyPurchaseOrderAskAI.e2e.js`, `runAllE2E.js`, `docs/e2e-coverage-matrix.md` | The dry run itself. |

Log each turn with session, steps, tool names, token counts, duration and result, without prompts or SAP data.

**Done when:** the pre-report gate passes, including unit-only line coverage above 98% (the last recorded run, with the
sidecar, was 97.98%); and, after decision 4 and a written "go", one order drafted by the agent is saved from the form,
read back from SAP, and has a `CONFIRMED` attempt row.

### Phase 2: prove that it helps

1. **Small gate first:** about ten read-only questions and three drafts, without any SAP write. If the configured model
   fails, change the model before building more.
2. **Question set:** grow to 30 questions with invented data, including refusals and SAP text that tries to instruct the
   model. Check the answer as well as the tool. Run each case three times. Name an owner and run it on every change of
   prompt, model or tools, not in normal CI.
3. **Compare** with the existing Ask AI chat, then decide whether both stay.
4. **Native tool calls** if the set shows format errors. The personal-data filter for NVIDIA must then also cover tool
   arguments. Tool-call quality of the configured model is **Not verified**.

**Done when:** at least 90% of the cases are right (proposed value) and no refusal or safety case fails.

### Phase 3: second domain

1. Add read-only sales tools to the same loop, as a second tool list. The page suggests the domain, and the server checks
   it against the user's roles.
2. Add maintenance and warehouse one at a time, each with its own question set.
3. **LangGraph.js only if** the set shows cross-domain questions that the loop fails. Then test it beside the installed CAP
   version on a branch first, call `aiClient.js` from its steps, and keep LangSmith tracing off with a test for that:
   `@langchain/core` installs its client, and tracing would send prompts to an outside service.

**Done when:** sales reaches the Phase 2 values and purchasing is no worse.

### Phase 4: more drafts, and document search if needed

- **One form at a time,** when users ask for it. The form's normal create must already have duplicate protection, handle
  unconfirmed results and have a proven live run.
- **Document search only if** the question set shows failures that need long text. Try PostgreSQL's built-in text search
  first. Add pgvector only if that is not enough, with the `pg18` image, a backup, a restore test and a rollback.

### Phase 5: scale, only when a trigger is met

| Component | Trigger |
| --- | --- |
| Redis and shared sessions | A second app instance is approved |
| Streamed steps, resume after closing the browser | Measured turns are too slow for users |
| BullMQ workers | An approved use case runs longer than a user waits |
| Separate SAP connection limits for the agent | Agent reads measurably slow other users |
| Second AI provider as fallback | Outages are recorded, and the owner accepts data going to both providers |
| OpenTelemetry and a trace viewer | Logs cannot explain real incidents, and retention for traces is agreed |

## Rollback

- First action: turn the agent off (`AI_AGENT_ENABLED`). This works for Phases 1 to 4.
- Deploying a version from before Phase 0 brings the defects back and has no agent switch. Then also set
  `AI_ENABLED=false`, which turns off all AI chat.
- Phases 0 to 3 add no tables or columns. Rows deleted in step 1.7 do not come back with an older version.
- Take a backup before step 1.7 and before any database image change.

## Alternatives Weighed

- **Python sidecar:** rejected by the owner on 2026-12-26, for the reasons under "Two agent runtimes exist". It becomes sensible if a
  required library exists only in Python.
- **Approval inside the chat:** rejected by the owner on 2026-12-26. It would rebuild protection the form already has.
- **LangGraph.js now or fixed for Phase 3:** it adds dependencies before a need is measured. It stays an option in Phase 3.
- **All five layers at once:** not recommended. It adds several services to operate before one agent-created purchase
  order has been proven in SAP.

## Key Decisions & Staging for Next Steps

| No. | Decision for the owner | Recommendation | Needed before |
| --- | --- | --- | --- |
| 1 | Which runtime stays: Node.js or the Python sidecar? | **Decided 2026-12-26: Node.js.** LangGraph.js is judged in Phase 3 | Done |
| 2 | How long are agent conversations and drafts kept? | 30 days for both. Tool results are not stored | Step 1.7 |
| 3 | Which purchase order fields, prices included, may go to the AI provider? | Only the fields the answer needs, no user names | Step 1.5 |
| 4 | Must personal names be masked for NVIDIA? They are not today. | Yes, or use SAP AI Core | First live turn with real data |
| 5 | Which provider and model are used in production? | Decide with the question set | End of Phase 2 |
| 6 | Does the agent open a filled form, or does the user approve inside the chat? | **Decided 2026-12-26: open the form** | Done |

**Not verified:** provider retention, training use and region; tool-call quality of the configured model; any live agent
turn in a browser or against SAP; whether an agent proposal was ever approved in a real system; whether LangGraph.js runs next to the installed CAP version.

## Review record (2026-12-26)

All seven reviewers completed: design, code accuracy, simplicity, comprehension, readiness, structure, trade-offs.

| Finding | Reviewers | Result |
| --- | --- | --- |
| Renaming the header does not fix D1 | code accuracy, readiness, trade-offs | Tested, confirmed, fixed in the plan |
| Outcome after an error is unreliable, and the guard is per session | all seven, in part or in full | Confirmed; removed by the form |
| The card would hide sent values | five | Confirmed; removed by the form |
| Use the existing create form | simplicity, trade-offs | Accepted; chosen by the owner (6) |
| Off switch had no step | six | Accepted, now first in Phase 0 |
| Do not store tool results | simplicity, trade-offs | Accepted, step 1.4 |
| The filter rewrites the order (D7) | design | Tested, confirmed |
| `mmTools.js` change must go with the sidecar | code accuracy | Tested, confirmed; the first version was wrong |
| LangGraph without a measured need | simplicity, structure, trade-offs | Accepted, now conditional |
| Maintenance notification fails the Phase 4 condition | design, structure, trade-offs | Confirmed; fixed order dropped, condition reworded |
| Scoped users may lose rows when fields are cut | code accuracy | Only when missing scope values are enforced; covered by the test in 1.5 |
| Invoicing party and price unit could differ unseen | comprehension, readiness | Partly contested: the CAP action does not accept these fields, so they always take defaults |
