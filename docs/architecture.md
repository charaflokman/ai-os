# AI OS Architecture

Last updated: 2026-07-30

AI OS is a modular, resource-aware multi-agent operating system. Its job is not to pick the biggest model. Its job is to choose the best legal, reliable, verifiable, and cost-aware configuration for the current task.

## Phase 0 Findings

- Local workspace was empty and not a Git repository.
- ECC was inspected through official GitHub metadata and raw files; no dependencies were installed.
- ECC is the strongest immediate design reference: skills-first workflows, small role configs, explicit external-action boundaries, token optimization, verification loops, and conservative MCP use.
- OpenHands is promising as a later execution-plane/runtime candidate, but too heavy to make a Phase 1 dependency without benchmarking.
- MCP should be an integration standard, not a default pile of tools. Default MCP servers should be near zero and must earn their context cost.
- Playwright should be used first as a deterministic test/verification library. Playwright MCP is optional for sessionful browser work.
- Observability should start with local structured traces shaped like OpenTelemetry, then optionally export to self-hosted Langfuse.
- Model gateway support should be abstract. Direct provider adapters come first; hosted gateways such as OpenRouter and self-hosted options such as LiteLLM can be added after policy/security review.

## Core Principles

1. Maximize task-specific output quality.
2. Minimize AI OS overhead: internal planning, routing, agent chatter, and evaluation must justify their token cost.
3. Prefer deterministic services over LLM agents when deterministic code is enough.
4. Treat provider policy as a runtime constraint, not documentation trivia.
5. Keep human approval in the loop for sensitive, irreversible, external, destructive, paid, credential, or policy-unclear actions.
6. Verify results with tests, citations, traces, or reproducible artifacts.
7. Persist structured artifacts instead of re-sending large context between agents.

## System View

```mermaid
flowchart TD
    User["User"]
    Intake["Daily Mission Intake Agent"]
    Master["Master Agent"]
    Executive["Executive / Chief Agent"]
    Orchestrator["Task / Workflow Orchestrator"]
    Policy["Policy + Approval Layer"]
    Resource["Resource Economist + Quota Forecast"]
    Router["Model Router"]
    Tools["Tool Registry + Sandbox"]
    Agents["Specialized Agents and Deterministic Services"]
    State["State, Memory, Artifacts"]
    Trace["Observability + Evaluation"]
    Reporter["Results Reporter"]

    User --> Intake
    Intake --> Master
    Master --> Executive
    Executive --> Orchestrator
    Orchestrator --> Policy
    Orchestrator --> Resource
    Resource --> Router
    Policy --> Tools
    Router --> Agents
    Tools --> Agents
    Agents --> State
    Agents --> Trace
    Trace --> Executive
    State --> Executive
    Executive --> Reporter
    Reporter --> User
```

## Major Subsystems

### Human Interface Layer

- Daily Mission Intake Agent asks adaptive questions and produces a Mission Brief.
- Human Interface Agent reports status in Simple, Normal, or Advanced mode.
- Approval Agent decides when human consent is required.

### Control Plane

- Master Agent owns end-to-end mission alignment.
- Executive Agent acts as project manager and completion judge.
- Task/Workflow Orchestrator converts the Mission Brief into a DAG with dependencies, retries, checkpoints, verification stages, and dynamic replanning.

### Resource and Policy Plane

- Provider Policy Registry controls which providers, accounts, keys, and routes may be used.
- Resource Economist estimates tokens, latency, quota, cost, tool calls, retry cost, and reliability.
- Quota Forecast Agent predicts exhaustion and reset windows.
- Model Router selects per-task configurations using capability, policy status, quota, latency, reliability, context window, and cost.

### Execution Plane

- Specialized agents are used only where LLM reasoning adds value.
- Deterministic services handle DAG execution, quota math, policy checks, schema validation, state persistence, retries, cache lookup, and artifact storage.
- Tool Discovery proposes new tools; Tool Lifecycle Manager gates them through security, license, policy, sandbox, benchmark, comparison, recommendation, and human approval.

### Quality and Evolution Plane

- Evaluator checks task-specific correctness and quality.
- Natural Writing & Editorial Agent improves writing quality only when the task actually requires writing or editing.
- Regression Guard prevents improvements in one task type from becoming global regressions.
- Failure Analyst stores structured failure knowledge.
- Experiment Manager supports A/B, shadow tests, and controlled comparisons.
- Evolution Agent proposes improvements but does not deploy experiments automatically.

### Persistence Plane

Use local-first structured storage in Phase 1:

- SQLite for registry, tasks, quotas, trace metadata, and evaluations.
- Filesystem task workspaces for mission briefs, plans, state, artifacts, evidence, traces, reports, and checkpoints.
- Secrets remain outside the database and filesystem artifacts unless explicitly stored by an approved secret manager.

## Workspace Layout

```text
workspace/
  task_id/
    mission.json
    plan.json
    state.json
    artifacts/
    evidence/
    traces/
    reports/
    checkpoints/
```

## Default Execution Policy

- Read-only external actions by default.
- No credential creation, provider signup, account switching, paid action, email modification, GitHub push/merge, deployment, destructive filesystem operation, or third-party write without approval.
- Unknown policy means disabled by default.
- Quota accumulation through multiple accounts is prohibited unless an official provider policy explicitly permits it for the exact use case.

## Phase 1 Target Architecture

Phase 1 should implement the smallest useful core:

- Mission intake and Mission Brief generation.
- Policy-aware provider/account registry.
- Resource estimates and model routing interfaces.
- Workflow DAG planning and execution state.
- Trace recording with redaction.
- Human Interface modes.
- Results Reporter.

Phase 1 should not implement every named agent as an active LLM. Many of them should start as deterministic services or documented interfaces.

## Initial Technology Choices

| Area | Phase 1 default | Rationale |
|---|---|---|
| Language/runtime | TypeScript or Python, selected after user confirms implementation stack | Both fit agent orchestration; avoid premature scaffolding. |
| State | SQLite + filesystem artifacts | Simple, local, auditable, easy to test. |
| Validation | JSON Schema or Pydantic/Zod | Structured inter-agent contracts. |
| Observability | Local JSONL traces shaped for OpenTelemetry/Langfuse | No external service required at first. |
| Browser testing | Playwright library/CLI | Deterministic and verifiable. |
| Model access | Provider adapter interface | Keeps policy and quota checks centralized. |
| Gateway | Optional adapter for OpenRouter/LiteLLM later | Avoids lock-in and policy ambiguity. |
| Skills | Filesystem skill registry inspired by ECC | Token-efficient reusable workflows. |

## Non-Goals For Phase 1

- No account farming.
- No automatic signup.
- No CAPTCHA, 2FA, phone, identity, or anti-abuse bypass.
- No automatic installation of untrusted tools.
- No hosted observability or hosted gateway connection without approval.
- No blanket import of ECC, OpenHands, or large MCP catalogs.
