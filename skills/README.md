# Agent skills workspace

Skills are small, on-demand playbooks (`SKILL.md`) that AI coding agents load when a task
matches their `description`. Pattern follows SAP's "skills workspace for CAP development"
blog post (community.sap.com, June 2026).

## Shared instructions and IDE support

- `AGENTS.md` is the canonical project policy. `WORKSTATUS.md` remains the source of truth for change history and validation.
- IDE-specific instruction files are thin entry points that point back to `AGENTS.md` and this catalog. Do not duplicate project policy in them.
- Personal agent tools (for example output-compression proxies, response-style plugins, status lines) are configured in each developer's own user-level agent settings, not in this repository. Do not add their rules, hooks, or instruction files here; `AGENTS.md` stays the only project policy.
- Each skill is authored once at `skills/<name>/SKILL.md`. Agent skill discovery uses symlinks to these canonical directories; never copy skills into IDE configuration folders.
- Current repository entry points:

| IDE / agent | Project entry point | Skill discovery | MCP configuration |
| --- | --- | --- | --- |
| Codex | Root `AGENTS.md` | `.agents/skills/<name>` | `.codex/config.toml` |
| Antigravity IDE / CLI | Root `AGENTS.md` | `.agents/skills/<name>` | `.agents/mcp_config.json` |
| Claude Code | Root `AGENTS.md` plus `.claude/` discovery | `.claude/skills/<name>` | Root `.mcp.json` |
| OpenCode | `.opencode/` discovery and root instructions | `.opencode/skills/<name>` (also compatible with `.agents/skills/` and `.claude/skills/`) | `opencode.json` |
| Cursor | `.cursor/rules/project.mdc` and root `AGENTS.md` | Read a matching skill from `skills/` when its description applies | `.cursor/mcp.json` |
| GitHub Copilot Chat | `.github/copilot-instructions.md` | Read a matching skill from `skills/` when its description applies | Root `.mcp.json` (portable Copilot format) |
| Gemini CLI | Root `GEMINI.md` imports `AGENTS.md` and this catalog | Read a matching skill from `skills/` when its description applies | `.gemini/settings.json` |

For another IDE or agent, configure its repository instruction feature to include `AGENTS.md`, then tell it to consult this catalog and load only the relevant `skills/<name>/SKILL.md`. If that tool cannot discover skills, the instructions remain usable by opening the relevant file directly. IDE integrations and skill auto-discovery are version-dependent; verify them in the target IDE after setup rather than assuming they are active.

## Conventions

- **Frontmatter is the trigger:** `name` and `description` are required; write the description as a classifier (when to use, synonyms, file areas).
- **Keep skills small** (1–6k tokens). Split rather than grow.
- **`AGENTS.md` budget:** `AGENTS.md` stays under 23 KiB so every agent loads it whole (`test/unit/tools/codexInstructionBudget.test.js`). Its sections keep the mandatory summary and name the skill that holds the detail.
- **MCP servers** for live docs/model lookups are configured per agent in the locations above (`cds-mcp`, `ui5-mcp`). Keep server names, pinned packages, and arguments synchronized. Skills say *when* to query them.
  Moved from `AGENTS.md`: MCP servers `cds-mcp` (`@cap-js/mcp-server@0.0.8`) and `ui5-mcp` (`@ui5/mcp-server@0.3.2`) are configured for supported agents in `.mcp.json`, `.codex/config.toml`, `.cursor/mcp.json`, `.gemini/settings.json`, `.agents/mcp_config.json`, and `opencode.json`. Keep these native configurations in sync when changing server definitions. The root `.mcp.json` is used by Claude Code and portable Copilot clients.
- **Evals/scratch:** directories matching `*-workspace/` are gitignored.
- Project rules in `AGENTS.md` apply regardless of which IDE or skill is active.

## Catalog

| Skill | Use when | Source / licence |
| --- | --- | --- |
| `sap-cap` | CDS models, CAP services and handlers in `db/`, `srv/`; cds-mcp fallback rules | adapted from SAP-samples/cap-agentic-engineered (Apache-2.0) |
| `sap-ui5` | Freestyle SAPUI5 views, fragments, controllers in `app/fiori-app` | adapted from SAP-samples/cap-agentic-engineered (Apache-2.0) |
| `sap-fiori-guidelines` | Fiori design decisions: floorplans, controls, messages, a11y | copied verbatim from SAP/ai-skills-library (Apache-2.0) |
| `sap-s4hana-api-discovery` | Verify SAP OData/RFC contracts and backend capability before integration changes; full SAP API Discovery protocol, Definition of Done, creatable-services workbook steps | project-authored |
| `sap-s4hana-integration` | Implement adapters and safe S/4 calls after the contract is verified; five-point pre-change checklist | project-authored |
| `sap-test-validation` | Select project checks and record verified results in `WORKSTATUS.md`; per-area validation table, Business E2E coverage rules, dead-code review checklist | project-authored |
| `sap-ai-integration-privacy` | Review AI provider integration, prompt boundaries, and data privacy in the CAP AI flow | project-authored |

## Adding a skill

1. Create `skills/<name>/SKILL.md` with frontmatter and the one workflow that works.
2. Add discovery symlinks for each supported skills directory: `.agents/skills/`, `.claude/skills/`, and `.opencode/skills/`.
   From each directory, link `<name>` to `../../skills/<name>`.
3. Add a row to the catalog above and a `WORKSTATUS.md` entry.
4. After real sessions, fold what the agent got wrong back into the skill.
