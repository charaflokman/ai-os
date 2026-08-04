# AI OS Agents and Services

Last updated: 2026-07-30

AI OS uses "agent" only when LLM judgment is needed. Everything else should be a deterministic service, scheduler, evaluator, database worker, or event handler.

## Phase 1 Core Agents

| Component | Primitive | Responsibility | Required output |
|---|---|---|---|
| Daily Mission Intake Agent | LLM agent | Adaptive structured interview; produce Mission Brief | `mission.json` and human-readable brief |
| Master Agent | LLM agent | Own mission alignment and final outcome | executive handoff and final acceptance request |
| Executive / Chief Agent | LLM agent | Prioritize tasks, supervise workflow, replan, decide done/not done | executive decisions and completion judgment |
| Task / Workflow Orchestrator | deterministic service with optional LLM planning | Convert mission to DAG; manage dependencies, retries, checkpoints | `plan.json`, node state updates |
| Task Difficulty Agent | deterministic rubric plus optional LLM | Estimate reasoning/coding/research/context/tool/risk/token difficulty | difficulty profile |
| Resource Economist Agent | deterministic service | Estimate tokens, tools, latency, quota, retries, cost; choose legal config candidates | resource plan |
| Model Router | deterministic policy/ranking service | Pick model/provider/account route per task type | route decision with rationale |
| Account & Provider Pool Manager | deterministic service | Track allowed providers/accounts/projects/keys and policy state | provider/account registry records |
| State & Recovery Agent | service | Persist task state, checkpoints, outputs, traces, failures | resumable state |
| Observability / Trace Agent | service | Write redacted structured traces | trace records |
| Human Interface Agent | LLM or deterministic template | Translate state into Simple/Normal/Advanced updates | user-facing status/report |

## Phase 2 Quality Agents

| Component | Primitive | Responsibility |
|---|---|---|
| Evaluator Agent | LLM plus deterministic tests | Judge outputs against task-specific criteria, correctness, completeness, reliability, efficiency |
| Results Reporter | deterministic template plus LLM summary | Produce post-task report with tools, resources, failures, quality, and next steps |
| Failure Analyst | LLM/service hybrid | Classify model, planning, tool, quota, prompt, context, and external failures |
| Experiment Manager | service | Run controlled comparisons and shadow tests |
| Shadow Agent | LLM agent | Evaluate alternative configuration without affecting primary task |
| Regression Guard | service plus evaluator | Prevent broad adoption of task-specific improvements that harm other task types |

## Phase 3 Evolution Agents

| Component | Primitive | Responsibility |
|---|---|---|
| Tool Discovery Agent | LLM plus search/API service | Find candidate tools, MCP servers, frameworks, and research repos |
| Web/GitHub Scout | service plus LLM summarizer | Monitor approved sources for relevant developments |
| Capability Gap Analyst | LLM over historical traces | Identify missing tools, weak capabilities, and repeated failures |
| Evolution Agent | LLM | Propose improvements to models, prompts, skills, workflows, tools, and configurations |
| Prompt / Skill Optimizer | service plus evaluator | Generate, evaluate, version, and roll back prompt/skill variants |
| Skill Composer | LLM | Compose temporary skills from existing skills and propose promotion after repeated success |
| Configuration Evolution | service | Treat model + agent + skill + prompt + tools + context + workflow + verification as one versioned config |

## Agent Registry (Phase 19, 3.2 — implemented)

`src/core/agentRegistry.ts` is the single authoritative registry of agents that
actually exist in the Core. Agent kinds: `llm`, `deterministic_service`,
`hybrid`, `human_gate`. The registry is fail-closed (duplicate/empty ids
rejected, atomic bulk register, defensive copies) and is exposed additively via
`system.agents` / `system.agentPlanView` (no IPC surface change). It registers
exactly the 8 agents the planner assigns:

| id | kind |
|---|---|
| `task_workflow_orchestrator` | deterministic_service |
| `research_agent` | llm |
| `implementation_agent` | llm |
| `verification_service` | deterministic_service |
| `natural_writing_editorial_agent` | llm |
| `approval_agent` | human_gate |
| `evaluator` | hybrid |
| `results_reporter` | hybrid |

## Natural Writing & Editorial Agent

| Component | Primitive | Responsibility |
|---|---|---|
| Natural Writing & Editorial Agent | LLM agent, activated only for writing/editing tasks | Improve naturalness, clarity, coherence, tone, sentence variety, concision, paragraph structure, and audience fit while preserving meaning, factual accuracy, citations, and technical terminology. |

Activation limits:

- Activate only when writing/editing quality is relevant.
- Do not give it unrestricted access to every task.
- Do not use it to bypass AI detectors, academic integrity systems, plagiarism systems, or attribution mechanisms.
- For academic work, use it to help the user improve their own writing and understanding, not to misrepresent authorship.

## Phase 4 Operations Agents

| Component | Primitive | Responsibility |
|---|---|---|
| Background Task Manager | scheduler | Run lower-priority recurring work |
| Security Auditor | scanner plus LLM review | Audit dependencies, MCP servers, permissions, secrets, and suspicious behavior |
| Memory Curator | service plus LLM summarizer | Maintain useful memory and remove stale/redundant/sensitive content |
| Knowledge Scout | service plus LLM verifier | Monitor approved sources and track source, date, relevance, confidence, and changes |
| Tool Sandbox / Lifecycle Manager | service | Gate new tools through discovery, security, license, policy, sandbox, benchmark, comparison, recommendation, approval, installation |
| Quota Forecast Agent | service | Track usage, reset times, and exhaustion forecasts |

## Phase 5 Productivity and Research Agents

| Component | Primitive | Responsibility |
|---|---|---|
| Research / Education Agent | LLM agent | Literature review, school/university support, paper analysis, source comparison, concept explanation |
| Source / Citation Verifier | service plus LLM | Map claim -> source -> evidence -> verification; flag weak or unsupported claims |
| Daily Email Intelligence Agent | service plus LLM summarizer | Produce daily digest from authorized email; no send/delete/modify without approval |

## Daily Mission Intake Workflow

The intake agent starts with:

```text
What do you want to accomplish today?
```

It then asks only missing, material questions. It must collect:

- Goal and success criteria.
- Context and prior work.
- Required output.
- Constraints and must-haves.
- Resources such as files, URLs, repos, tools, accounts, APIs, and knowledge bases.
- Deadline, urgency, milestones, and priority.
- Quality target: fastest reasonable, balanced, highest quality, research-grade, or production-grade.
- Collaboration mode: autonomous execution, approvals before major decisions, continuous interaction, or final report only.
- Risk level and sensitive/irreversible actions.
- Task-specific preferences.

Mission Brief shape:

```text
MISSION
Objective:
Success Criteria:
Context:
Required Output:
Constraints:
Resources:
Deadline:
Quality Target:
Risk Level:
User Approval Policy:
Known Unknowns:
Open Questions:
```

## Account Setup & Verification Agent

This agent is allowed to prepare account setup flows, but not complete human verification.

Allowed:

- Navigate to official provider signup/setup pages.
- Explain required steps.
- Prefer OAuth over passwords.
- Help configure API keys into the secrets abstraction.
- Stop for CAPTCHA, 2FA, phone verification, identity verification, payment confirmation, or unclear terms.

Forbidden:

- Bypassing CAPTCHA, 2FA, phone verification, identity checks, anti-bot systems, account restrictions, geography restrictions, or rate limits.
- Storing passwords in source code, logs, traces, screenshots, prompts, or agent messages.
- Exposing credentials to agents that do not need them.
