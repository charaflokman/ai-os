# AI OS Roadmap

Last updated: 2026-08-03

## Phase 0 - Research and Architecture

Status: in progress, documentation pass complete.

Completed in this pass:

- Inspected the local workspace.
- Inspected ECC through official GitHub metadata and raw repository files.
- Inspected OpenHands, MCP, Playwright, Langfuse, LiteLLM, and OpenRouter at a policy/component level.
- Created provider policy baseline.
- Designed high-level architecture.
- Designed agent/service catalogue.
- Designed communication protocol.
- Designed data model.
- Designed quota/resource model.
- Designed security model.
- Created setup and testing plans.

Remaining before implementation:

- User confirms Phase 1 implementation stack.
- User confirms whether account identifiers should remain in local docs or be moved to an encrypted/private registry.
- User confirms whether AI OS should start as a CLI, local service, web UI, or library.
- Re-check any provider policy immediately before enabling credentials.

## Phase 1 - Core OS

Goal: build a small local core that can intake a mission, plan a workflow, choose legal mocked resources, persist state, record redacted traces, and report results.

Incremental plan:

1. Project scaffold and test harness.
2. Schema definitions for policies, accounts, missions, plans, traces, quotas, evaluations, approvals, and results.
3. Local persistence: SQLite plus task workspace folders.
4. Provider Policy Registry and Account/Provider Pool Manager.
5. Daily Mission Intake Agent prompt/workflow and Mission Brief output.
6. Task Difficulty Agent deterministic rubric.
7. Resource Economist and Model Router with mocked providers.
8. Workflow Orchestrator with DAG execution, checkpoints, retries, and resume.
9. Observability/Trace Agent with redaction.
10. Human Interface Agent modes: Simple, Normal, Advanced.
11. Results Reporter.
12. Phase 1 test suite and Phase Report.

Phase 1 should not:

- Connect real provider accounts.
- Create credentials.
- Install ECC globally.
- Deploy OpenHands.
- Enable hosted Langfuse.
- Enable OpenRouter.
- Add large MCP catalogs.

## Phase 2 - Quality

Add:

- Evaluator Agent.
- Failure Analyst.
- Experiment Manager.
- Shadow Agent.
- Regression Guard.
- Stronger result quality scoring.

## Phase 3 - Evolution

Add:

- Tool Discovery Agent.
- Web/GitHub Scout.
- Capability Gap Analyst.
- Evolution Agent.
- Prompt/Skill Optimizer.
- Skill Composer.
- Configuration Evolution.

## Phase 4 - Operations

Add:

- Background Task Manager.
- Security Auditor.
- Memory Curator.
- Knowledge Scout.
- Tool Sandbox / Lifecycle Manager.
- Quota Forecast Agent.

## Phase 5 - Research and Personal Productivity

Add:

- Research/Education Agent.
- Source/Citation Verifier.
- Daily Email Intelligence Agent.

## Desktop + Core Evolution Roadmap (post release-candidate)

Status (2026-08-03): 3.1 and 3.2 COMPLETE (Phase 19); 3.3/3.4 pending (next prompt).

### 3.1 — UI/UX Hardening & Mode System (COMPLETE)

- Fix double-encoded mojibake (36 sequences) in `desktop/renderer/app-main.js`.
- Unify renderer error classification on the Core IPC 18-code set; honest tones;
  8 new locale keys + 3 removed across all 5 locales (exact parity).
- Normal / Developer mode: `router.js` mode APIs (additive, 15-screen registry
  unchanged), `#tb-mode` topbar button, `setMode` + persistence + nav guard +
  palette action + Ctrl+Shift+M + settings select, developer accent styling.
- Premium design/motion pass (screen-in rise, stat hover lift, ok-dot pulse).
- RTL/hardcoded strings: `" GB"`/`" req"`/`" ID"` → `common.unit.gb`,
  `common.unit.req`, `tasks.id`.
- Docs: `docs/phase-19-plan.md`, `docs/phase-19-report.md`.

### 3.2 — Agent Foundation (COMPLETE)

- `src/core/agentRegistry.ts`: `AgentDefinition` schema, fail-closed
  `AgentRegistry`, `createDefaultAgentRegistry()` (exactly the 8 planner agents),
  defensive `agentPlanView(plan, registry)`.
- Wired additively into `src/core/system.ts` (`agents` + `agentPlanView`); no new
  IPC surface.
- Docs: `docs/phase-19-plan.md`, `docs/phase-19-report.md`.

### 3.3 / 3.4 — Pending (continuation)

- Builds on the 3.2 registry. Scope to be authored in `docs/phase-20-plan.md` at
  the next prompt.

## Confirmation Required

Large architectural implementation should wait for user confirmation. Recommended decision request:

```text
Please confirm Phase 1 implementation and choose:
1. Stack: TypeScript or Python
2. Interface: CLI, local web UI, or library-first
3. Registry privacy: keep email identifiers in local docs or move to private encrypted/local config
```

