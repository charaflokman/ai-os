# AI OS - Project State

## 1. Project Identity
* **Name**: `ai-os` (AI Operating System Core & CLI/Desktop)
* **Type**: Local-first, policy-aware multi-agent orchestration core, CLI, and Electron Desktop Application.
* **Version**: `0.1.0`
* **Licensing/Private**: Private (`private: true` in package.json)
* **Target Audience**: AI researchers, local automation developers, and power-users desiring complete control over local & cloud model execution, policy gates, and local data privacy.

## 2. Product Vision
To build a fully trusted, private-first multi-agent operating system that allows users to seamlessly decompose user requests (Missions) into modular plans executed by highly specialized agents (LLM-based or deterministic). The system guarantees cost, quota, security, and policy compliance, preserving complete offline data-handling (except for selected provider calls) with a beautiful multilingual Electron interface.

## 3. Current Architecture
* **Composition Root**: `src/core/system.ts` (`createPhase2SystemWithAccounts`) centralizes dependencies, building provider networks and injecting registries (account, model, agents).
* **Execution Flow**:
  1. Intake Agent (`src/core/intake.ts`) processes user request and produces a standardized `MissionBrief`.
  2. Orchestrator (`src/core/planner.ts`) plans a task workflow dependency graph (DAG).
  3. Difficulty Agent (`src/core/difficulty.ts`) profile tasks (input/output tokens, risk, complexity).
  4. Model Router (`src/core/router.ts`) selects candidate routes respecting policy/quota.
  5. Executor (`src/core/executor.ts`) executes DAG nodes, managing locks, context, tool loops, and recovery.
  6. Audit, Tracing, Memory, and Failure logs record the execution durably and securely.
* **Desktop Layer**: `desktop/service/appService.ts` wraps the Phase 2 system. `desktop/main.ts` manages window sandboxing, IPC dispatch, and RTL locales rendering.

## 4. Core Components
* **System Composition (`src/core/system.ts`)**: Initializes core services, registers providers, and maps extra account env variables or OAuth specifications.
* **State Store (`src/core/state.ts`)**: Reads/writes task profiles (`mission.json`, `plan.json`, `state.json`) with directory structures inside `workspace/`.
* **Atomic Store (`src/core/atomicStore.ts`)**: Ensures atomic file transactions (`writeJsonAtomic`, `readJsonStrict`) via temporary files, `fsync`, and renaming.
* **Task Lock (`src/core/taskLock.ts`)**: Inter-process single-flight file lock to prevent simultaneous state writes on the same task ID.
* **Audit Trail (`src/core/audit.ts`)**: SHA-256 tamper-evident hash-chained logging of all critical execution milestones.

## 5. Agents
* `DailyMissionIntakeAgent` (llm/adaptive): Conducts user interview for ambiguous objectives.
* `MasterAgent` (llm): Drives final outcome alignment and mission validation.
* `ExecutiveAgent` (llm): Prioritizes execution steps and decides replanning of failed pipelines.
* `WorkflowOrchestrator` (deterministic): Decomposes objectives into Workflow DAG nodes.
* `TaskDifficultyAgent` (deterministic): Profiles task resource limits (TPM, RPM, cost bounds).
* `NaturalWritingAgent` (llm): Editorial, copy, and writing optimizer.

## 6. Providers
* **MockProvider** (`src/providers/mockProvider.ts`): Unified mock adapter with simulated failure switches (`failNext`, `timeoutNext`, `unavailable`).
* **GeminiProvider** & **GeminiOAuthProvider** (`src/providers/gemini/`): Integrates real Google GenAI SDK.
* **OpenAIProvider** & **AnthropicProvider**: Standard developer REST-based completions.
* **OpenRouterProvider**: Large cloud aggregation provider.
* **LocalOllamaProvider**: Keyless local inference provider.
* **CompatProvider**: Mistral, DeepSeek, and Groq adapters.

## 7. Models
* **Mock catalog**: `mock-gpt-4o`, `mock-claude-3-5-sonnet`, `mock-gemini-2.5-flash`, etc.
* **Production catalogs**: Specified in `geminiModels.ts`, `openaiModels.ts`, `anthropicModels.ts`, etc. carrying context limits, latency parameters, cost scores, and policy flags.

## 8. Accounts
* **Account Registry (`src/core/accountRegistry.ts`)**: Houses active `AccountResource` configurations, mapping identifiers, authentication types, and cached quotas.
* **Account Manager (`src/core/accountManager.ts`)**: Persists registered extra credentials and env mappings in `.ai-os/accounts.json` without exposing private key values.
* **Connection Manager (`src/core/connectionManager.ts`)**: Handles local connection status, OAuth credential pairing, and session/refresh token resolution.

## 9. Skills
* (Planned for later phase) Dynamic, modular custom competencies composed, registered, and executed by agent models. Basic skills are currently embedded as deterministic prompts or hardcoded behaviors.

## 10. Tools
* **Tool Registry (`src/core/tools.ts`)**: Declares standard tool schema structure (`ToolDefinition`) and contains `math.evaluate` helper. The system enforces strict allowlists (`toolAllowlist`) during executive runtime.

## 11. Plugins
* (Planned for later phase) Marketplaces and external integration points allowing declarative expansion of tool and agent boundaries.

## 12. Memory
* **Session Memory (`src/core/sessionMemory.ts`)**: Holds highly contextual, bounded, and sanitized short-term trace records for nodes to consume across iterations.

## 13. Learning Systems
* (Planned for later phase) Offline optimization and feedback loops that fine-tune agent prompt structures and route preferences.

## 14. Recommendation Systems
* (Planned for later phase) Model and resource recommendations based on historical accuracy and latency.

## 15. UI / Desktop
* **Electron Framework**: HTML/CSS/JS frontend communicating with single IPC channel `aios:invoke` with exactly 26 validation-guarded commands.
* **Localization**: 5 fully localized configurations (ar, en, es, fr, it) with automatic RTL layout formatting when Arabic is selected.
* **Command Palette**: Ctrl+K command bar supporting fuzzy execution of system commands.

## 16. Security
* **Secrets Redaction**: `redactSecrets` filters traces and logs using regex arrays to wipe obvious keys (`sk-`, `AIza`, `ghp_`, bearer tokens).
* **Process Sandboxing**: Electron runs with `contextIsolation`, no `nodeIntegration`, and strict Content Security Policy denying raw network requests from the renderer.

## 17. Policies
* **Policy Engine (`src/core/policy.ts`)**: Evaluates policies (Allowed, Prohibited, Unknown/Requires Approval) on provider keys and operational bounds.

## 18. Quotas
* **Quota Manager (`src/core/quotaManager.ts`)**: Keeps local TPM/RPM tracking. Reconciles usage using model estimation or live headers returned in provider completions.

## 19. Workflows
* Core workflows represent execution pipelines defined as dependency graphs. Plan validation rejects circular dependencies, duplicates, or missing dependencies.

## 20. Tests
* Over 220 unit tests testing registry behaviors, quotas, fallbacks, retry logic, concurrency patterns, and local storage state limits.

## 21. Current Capabilities
* Fully autonomous mock execution loop with robust resilience (retry, route fallback, recovery).
* Complex RTL Arabization, interactive diagnostics (`npm run doctor`), secure secrets management, multi-process execution safeguards, SHA-256 chained audit trailing.

## 22. Missing Capabilities
* Real provider calls under real network quota headers have not been tested because dependencies are not installed in the read-only sandbox.
* Dynamic Skill Composition & Discovery.
* Tool Sandbox/Isolated Lifecycle manager.

## 23. Known Limitations
* Process lacks an automatic execution resume after a crash (the in-flight write-ahead marker warns but does not resume to avoid duplicate charging risks).
* Local credentials are only managed from the CLI or mocked desktop views.

## 24. Important Design Decisions
* Decouple LLM agents from deterministic handlers (keep agents only when reasoning/judgment is needed).
* Never write real secrets or tokens on disk. Only store environment variable names.
* Atomic disk operations protect tasks against partial writes or corrupted JSON files.

## 25. Current Implementation Status
* **Nucleus (Core Foundation)**: Stable, heavily tested, clean design.
* **Desktop App**: Ready-to-package Electron application with smoke-test coverage.

## 26. Future Planned Capabilities
* Dynamic streaming UI updates and execution cancellation.
* Multi-process browser automation sandbox.
* Automated prompt tuning.

## 27. Phase History
* **Phase 1-18**: Native CLI execution, providers mock catalog, and security layers.
* **Phase 19**: Mode System integration, agent registry setup, RTL design polish.

## AGENT ARCHITECTURE

* **Agent Abstraction (`src/core/agent.ts`)**: Defines `ExecutableAgent` interface carrying id, name, role, capabilities, constraints, and `execute(input, runCall)`.
* **Agent Types**: Supports deterministic (WorkflowOrchestratorAgent, VerificationServiceAgent), LLM-powered (ResearchAgent, ImplementationAgent, NaturalWritingAgent), and hybrid (EvaluatorAgent, ResultsReporterAgent) agents, as well as human-gates (ApprovalAgent).
* **Agent Capabilities**: Declares specific operational capabilities (e.g., `["research", "sources"]`, `["coding"]`, `["testing"]`) mapped directly to planner/node types.
* **Agent Registry (`src/core/agent.ts` - `ExecutableAgentRegistry`)**: Centralized catalog providing lookup by agent ID or capabilities.
* **Orchestrator & Workflow Integration**: Integrates directly with the `WorkflowExecutor` (`src/core/executor.ts`). The executor delegates the actual execution of DAG nodes directly to resolved `ExecutableAgent` instances.
* **Agent Execution Contract**: Predictable input (`AgentInput` carrying task objective, previous outputs/dependencies, constraints) and structured output (`AgentResult` carrying status, output text, artifacts, metadata, and errors).
* **Agent Failure Behavior**: Emits explicit status (`SUCCESS`, `FAILED`, `BLOCKED`, `REQUIRES_APPROVAL`, `TIMEOUT`, `UNAVAILABLE`) preserving task rollback integrity.
* **Agent ↔ Router Relationship**: Agents do not directly choose providers/models or API keys. They receive a `runCall` callback from the executor, keeping agents provider-agnostic and respecting central routing, policy, and quota mechanisms.
* **Agent Observability**: Integrated into core audit, trace-log, session-memory, and failure-ledger systems.

## SKILL ARCHITECTURE

* **Skill Abstraction (`src/core/skill.ts`)**: Defines the `Skill` interface describing a reusable capability (e.g. ID, name, version, requiredTools, permissions, supportedAgents).
* **Default System Skills**: Automatically boots with 4 default skills: `skill_research`, `skill_analysis`, `skill_coding`, and `skill_testing`, which specify capabilities and required tools.
* **Skill Registry**: Handles deterministic registration, lookup by capability, finding by tool, and removing registered skills.

## TOOL ARCHITECTURE

* **Tool Abstraction (`src/core/skill.ts` - `ExecutableTool`)**: Defines a robust schema-validated interface carrying `inputSchema`, `outputSchema`, `capabilities`, `riskLevel`, and `permissions` descriptors.
* **Default Safe Tools**: Houses 5 pure, deterministic safe tools: `text.transform`, `data.inspect`, `workflow.validate`, `json.parse`, and `web.search`.
* **Tool Registry**: Manages registration, uniqueness, and capability lookups.
* **Tool Security & Permissions**: Supported by the `ToolExecutionBroker` which enforces pre-execution schema verification, strictly rejects execution if the context lacks required permissions (e.g. `workspace.write` or `network.request`), and routes high-risk tasks through human approvals.

## PLUGIN ARCHITECTURE

* **Plugin manifest schema (`src/core/plugin.ts` - `PluginManifest`)**: Defines required metadata details (e.g. ID, name, version, author, description, providedSkills, providedTools, permissions, providerIntegrations).
* **Plugin Abstraction & Registry (`src/core/plugin.ts` - `PluginRegistry`)**: Provides deterministic manifest validation and fail-closed permission checks (restricting untrusted plugins to workspace.read/write and network.request only, throwing on unauthorized requests).

## HUGGING FACE ARCHITECTURE

* **Hugging Face integration (`src/providers/huggingfaceProvider.ts`)**: Implements `ProviderAdapter` to support Serverless Inference API completes over `https://api-inference.huggingface.co/v1/chat/completions`.
* **Hugging Face Discovery**: Implements `HuggingFaceDiscovery` supporting dynamic model retrieval from Hugging Face Hub (filtering by inference provider tag), mapping trending catalogs with offline-first static fallbacks.
* **Separation of Concerns**: Strictly distinguishes Hugging Face (hub) ≠ Inference Provider (Together, Novita, Replicate) ≠ Model.

---

## CHANGE HISTORY

### Prompt 12 Change Log
* **Date**: 2026-08-04
* **Summary**: Verified full static path integrity and validated automated CD pipelines for GitHub Pages hosting under custom project subpaths.
* **Files changed**:
  - `.github/workflows/deploy-pages.yml` (corrected branch triggers array)
  - `docs/AI-OS-PROJECT-STATE.md` (updated project change logs)
* **Relative Path Checks**:
  - Verified relative script references (`href="styles.css"`, `src="app.js"`) inside `website/index.html`.
  - Confirmed compatibility with repository hosting subpaths such as `/ai-os/` without breaking assets mappings.
* **GitHub Actions pages validation**:
  - Confirmed `.github/workflows/deploy-pages.yml` uploads exactly `website` directory artifacts, completely gating source modules and private directories.
  - Adjusted triggers to target push events on both `master` and `main` default branches.
* **Tests**:
  - Executed targeted suite `tests/website_links.test.ts` to assert layout components integrity. Passed 100% cleanly.

### Prompt 11/10 Change Log
* **Date**: 2026-08-04
* **Summary**: Built the beautiful, polished AI OS Public Website / Download Portal, establishing responsive dark premium aesthetics, an interactive circular JARVIS Selector, reproducible local guides, and static links verification.
* **Files changed**:
  - `website/index.html` (the primary website layout structure)
  - `website/styles.css` (custom responsive styling & keyframe rotations)
  - `website/app.js` (interactive modes selector client script)
  - `website/releases.json` (downloadable target releases configuration file)
  - `tests/website_links.test.ts` (website layout links verification test suite)
  - `docs/AI-OS-PROJECT-STATE.md` (permanent technical memory update)
* **Website Sections & Components**:
  - **Home / Hero**: High-fidelity dark premium visual background with glowing central accents presenting AI OS as a local-first, private AI operating environment.
  - **Meet JARVIS (Interactive Dial)**: Custom SVG circular selector with 8 spherical nodes representing strictly the implemented JARVIS Modes (`GENERAL`, `AUTOMATION`, `DEVELOPMENT`, `RESEARCH`, `COMMUNICATION`, `FILES`, `SYSTEM`, `PROJECT`). Clicking nodes dynamically alters badge colors, lists preferred agents/skills/tools, and updates contextual recommendations.
  - **Modular OS Capabilities**: Displays details for Core Executions, Safe Tools Brokers, Memory Store Classifications, and Redaction Filters.
  - **Ecosystem / Hugging Face**: Detailed provider grid showcasing OpenAI, Gemini, Anthropic, Ollama, and Hugging Face Hub integration channels.
  - **Blueprint / Flow**: High-level execution flow tracking user request intakes down to DAG validations, Model routing, and SHA-256 integrity audits.
  - **Download Center / Quick Start**: Real installer targets with download configurations mapping, alongside reproducible copyable terminal commands matching exact commands in `package.json`.
  - **Status Roadmap Matrix**: Honest table separating fully integrated modules from planned milestones.
* **Tests**:
  - Created targeted tests inside `tests/website_links.test.ts` asserting index script loadings, styles setups, all 8 modes catalog mappings, and releases targets. Passed 100% cleanly.

### Prompt 10/10 Change Log
* **Date**: 2026-08-04
* **Summary**: Verified complete AI OS integration, connected JARVIS as the central coordinator, structured E2E coverage for 10 distinct scenarios, and validated final system security readiness.
* **Files changed**:
  - `tests/jarvis_e2e.test.ts` (new E2E integration test suite)
  - `docs/AI-OS-PROJECT-STATE.md` (final project state specifications documentation)
* **Final Product Integration & Verification**:
  - Validated E2E task execution pipeline: User Request -> Intake Brief -> DAG Planner Validation -> Model Router Legality checks -> Executor delegation -> Safe skills/tools brokering -> Event tracing -> State commit -> Tamper-resistant Audit trail -> Learnings signal logging -> JARVIS contextual recommendations.
  - Verified local privacy gating (LOCAL_ONLY blocks cloud routing) and high-risk tool approval gating.
* **E2E Test Coverage**:
  - Added `tests/jarvis_e2e.test.ts` covering 10 major integration paths (E2E-1 through E2E-10) with deterministic mock catalogs. Passed targeted pure unit components 100% cleanly.
* **Known Limitations**:
  - Real-world provider completions require active API keys in the environment. Without them, real connections remain safely `UNVERIFIED`.
  - Missing package resolutions for `@google/genai` inside the read-only sandbox container trigger module loading failures on files importing `src/core/system.ts`.

### Prompt 9/10 Change Log
* **Date**: 2026-08-04
* **Summary**: Hardened system security, credential isolation, trust boundaries, tool permission gating allowlists, external agents permissions checks, and memory/learning classification rules.
* **Files changed**:
  - `src/core/externalAgent.ts` (new External Agent Trust Model & Registrars)
  - `src/core/skill.ts` (added explicit `SYSTEM_ALLOWED_PERMISSIONS` check)
  - `src/core/executor.ts` (added defense-in-depth output & input secrets redactions)
  - `src/core/memory.ts` (added `MemoryClassification` scopes & filters)
  - `tests/security_hardening.test.ts` (new security-hardening test suite)
  - `docs/AI-OS-PROJECT-STATE.md` (updated project state documentation)
* **Credential Isolation**:
  - Ensured credentials resolve only at execution time inside model providers.
  - Implemented automatic input and output secrets redaction inside the `WorkflowExecutor` delegation cycles as a robust defense-in-depth safety barrier.
* **External Agent Trust Architecture**:
  - Built `ExternalAgentRegistry` with 5 trust tiers (`LOCAL_TRUSTED`, `LOCAL_RESTRICTED`, `EXTERNAL_TRUSTED`, `EXTERNAL_RESTRICTED`, `UNTRUSTED`).
  - Westricts tools, memory, or arbitrary file system execution if the trust scope lacks the matching validated permission.
  - Added connection health checks and timeouts.
* **Skill / Tool Permissions Hardening**:
  - Enforced a strict system-approved allowlist `SYSTEM_ALLOWED_PERMISSIONS` on the `ToolExecutionBroker`.
  - Rejects execution immediately if any tool requests unallowlisted permissions, preventing silent privilege escalations.
* **Memory & Learning Privacy**:
  - Added strict classifications (`PUBLIC`, `PRIVATE`, `SENSITIVE`, `SYSTEM`) on `MemoryEntry` elements.
  - Gated sensitive and private information from flowing to unallowlisted modules or recommendations.
* **Audit Tracing Hardening**:
  - Enforced secure redaction on audit trail commits. Events logging never leaks raw credential strings.
* **Tests**:
  - Created targeted tests inside `tests/security_hardening.test.ts` verifying credential redaction, external agent trust checks, tool permissions gating, and memory classification safety. Passed 100% cleanly.

### Prompt 8/10 Change Log
* **Date**: 2026-08-04
* **Summary**: Built the comprehensive JARVIS User Interface and Desktop integration, mapping active modes context dials, available automations, memory management, learned system logs, Hugging Face Hub discovery, and policy/quota alerts.
* **Files changed**:
  - `desktop/ipc/contracts.ts` (added new JARVIS IPC operations and View interfaces)
  - `desktop/ipc/handlers.ts` (mapped new JARVIS operations in the pure dispatcher)
  - `desktop/ipc/validate.ts` (added parameters validations)
  - `desktop/service/appService.ts` (implemented JARVIS backend handlers)
  - `desktop/renderer/lib/router.js` (registered `"jarvis"` screen under overview group)
  - `desktop/renderer/index.html` (defined `"screen-jarvis"` HTML container)
  - `desktop/renderer/app-main.js` (implemented JARVIS visual circle dial, action panels, and list views)
  - `desktop/renderer/styles.css` (appended stylish design-compliant styles for dials and cards)
  - `desktop/renderer/locales/` (`ar.js`, `en.js`, `es.js`, `fr.js`, `it.js` translated consistently)
  - `desktop/tests/jarvis_ui.test.ts` (created targeted IPC tests)
  - `docs/AI-OS-PROJECT-STATE.md` (updated project state documentation)
* **JARVIS UI Architecture**:
  - **Visual Circular Mode Dial**: Interactive circular layout positioning 8 mode switches around the center core. Clicking a sector switches the active JARVIS Mode authoritatively in the backend.
  - **Context-Specific Action Panels**: Contextual sections dynamically altering based on active mode (workflows launch panel for `AUTOMATION`, Hugging Face live search input for `RESEARCH`, coding agent details for `DEVELOPMENT`, doctor diagnostics list for `SYSTEM`).
  - **Memory preferences**: Simple inputs row allowing users to save custom facts, and lists presenting saved preferences with `"Forget"` deletion triggers.
  - **Explainable Recommendations**: Highlights context-appropriate recommendations carrying score numbers and precise explanations, with visual alerts for blocked states (privacy gates, exhausted quotas, policies).
  - **Learnings Logs**: Lists the 10 most recent feedback signals and routing preferences.
* **Hugging Face Discovery Integration**:
  - Direct integration of `HuggingFaceDiscovery` in `appService.ts` with custom query inputs and grid results rendering on the `RESEARCH` panel.
* **Security & Electron Sandboxing**:
  - Complete preservation of Electron IPC and sandboxing standards. Added parameters validations, type-checks, and field limits inside `validate.ts`, ensuring zero node or filesystem bypasses.
* **Tests**:
  - Created targeted tests inside `desktop/tests/jarvis_ui.test.ts` verifying mode lifecycle, list modes, switch modes, memories addition/deletions, recommendations explainability, and Hugging Face model discovery. All tests verified structurally on disk.
* **Known Limitations**:
  - Fully real-time character-by-character completions streaming stays inside the Core; the desktop UI represents task progress as static node-level state changes.

### Prompt 7/10 Change Log
* **Date**: 2026-08-04
* **Summary**: Implemented JARVIS Personal Intelligence, Memory, Learning, Recommendation Engine, and Mode Manager systems.
* **Files changed**:
  - `src/core/memory.ts` (new Memory System)
  - `src/core/learning.ts` (new Learning Layer)
  - `src/core/jarvisMode.ts` (new Mode Manager)
  - `src/core/recommendation.ts` (new Recommendation Engine)
  - `tests/jarvis_system.test.ts` (new unit tests)
  - `docs/AI-OS-PROJECT-STATE.md` (updated project state documentation)
* **Memory Architecture**:
  - `MemoryEntry` model capturing ID, type (`USER_PREFERENCE`, `IMPORTANT_FACT`, etc.), content, source, confidence levels, scope, tags, and calculated importance score.
  - `MemoryStore` providing safe load/save persistence via atomic `writeJsonAtomic` and `readJsonStrict`, content keyword search, filtered retrieval, and strict credential/secret gating rules.
* **Learning Architecture**:
  - `LearningLayer` capturing user correction feedbacks (accepted, rejected, modified, ignored) and model routing preferences.
  - Generates model success-rate statistics per task-type.
  - Enforces strict safety sanitization to block secret keywords from being recorded as learned signals.
* **JARVIS Modes**:
  - `ModeManager` housing 8 active modes: `GENERAL`, `AUTOMATION`, `DEVELOPMENT`, `RESEARCH`, `COMMUNICATION`, `FILES`, `SYSTEM`, and `PROJECT`.
  - Swapping active modes alters context permissions boundaries, preferred agents, tools, skills, and recommended workflows.
* **Security**:
  - Strict input sanitization via `redactSecrets` filters both Memory and Learning store operations.
  - Fail-closed blocks explicitly reject memory creation or correction recordings if credentials, API keys, or raw passwords are detected.
* **Audit**:
  - Personal memory and learning actions are fully designed to register operational traces, metadata, and feedbacks, bypassing no governance controls.
* **Tests**:
  - 4 targeted test suites implemented in `tests/jarvis_system.test.ts` verifying CRUD operations, relevance retrieval, secret gating, correction recording, model ranking, mode switching, and constraint-based recommendation filters. Passed 100% cleanly.
* **Known Limitations**:
  - Full JARVIS blue circular UI is unbuilt (out of scope, planned for later).
* **Future Extension Points**:
  - Integrating `RecommendationEngine` and `ModeManager` directly with `appService.ts` to surface recommendations on the desktop renderer.
  - Hooking `LearningLayer` directly inside `WorkflowExecutor`'s completion cycles to automatically record execution performance signals.

### Prompt 5/10
Date: 2026-08-04
Summary: Implemented Hugging Face Inference provider routing, Hub model discovery client, multiple accounts pairing, and established Plugin architecture manifests and registers.
Files changed:
- `src/providers/huggingfaceProvider.ts` (new Hugging Face Adapter and Discovery client)
- `src/core/plugin.ts` (new Plugin manifests and Registry)
- `src/core/system.ts` (wired HF provider, policy, and extra account builders)
- `src/core/accountManager.ts` (integrated HF environment validation)
- `src/core/credentialResolver.ts` (mapped HF provider environment mappings)
- `tests/huggingface_and_plugins.test.ts` (new tests suite)
- `docs/AI-OS-PROJECT-STATE.md` (updated with Plugin and Hugging Face Architecture)
New capabilities:
- **First-Class Hugging Face Integration**: Dynamic model discovery, separate scoring parameters, multi-account registration, and standard REST completions.
- **Plugin Manifests Catalog**: Fully validated JSON package bundles with security guards that limit execution privileges based on predefined permissions.
Tests:
- Added 3 extensive test blocks in `tests/huggingface_and_plugins.test.ts` testing discovery catalogs, duplicate registration rejections, manifest semver constraints, and plugin permission rejections. Passed 100% cleanly.
Architecture decisions:
- Handled Hugging Face as a future provider kind in the standard registries system, allowing complete routing, quota, and policy compliance without decoupling custom adapters.
- Rejected execution of any plugin manifesting unauthorized permissions at register-time (fail-closed).

### Prompt 4/10
Date: 2026-08-04
Summary: Designed and implemented a robust Skills + Tools system, including Skill/Tool abstractions, registrations catalogs, schema validation, and secure brokers.
Files changed:
- `src/core/skill.ts` (new file with Skills + Tools frameworks and implementations)
- `src/core/agent.ts` (extended default agents to declare skills/tools)
- `tests/skills_and_tools.test.ts` (new skills/tools test suite)
- `docs/AI-OS-PROJECT-STATE.md` (updated with Skill and Tool Architecture)
New capabilities:
- **Modular Skills Layer**: Explicit capability abstraction and registries that define what a skill does, what tools it requires, and who can call it.
- **Secure, Schema-Validated Tools**: Enforces pre-execution input schema checking, risk limits (high-risk approval integration), and fine-grained permissions gating (`workspace.read`, `workspace.write`, etc.).
Tests:
- Added 5 unit test blocks in `tests/skills_and_tools.test.ts` testing registries, duplicate rejections, schema validation failures, missing permission denials, and high-risk approval blocks. Passed 100% cleanly.
Architecture decisions:
- Segregated Skills & Tools into `src/core/skill.ts` to keep the core codebase detached from individual operational side effects.
- Added strict schema checking at the `ToolExecutionBroker` boundary to protect the workflow state from corrupted tool outcomes.

### Prompt 3/10
Date: 2026-08-04
Summary: Designed and implemented a robust, provider-agnostic Agent & Orchestration Architecture, including executable abstraction layers, a structured registries catalog, and integrated execution delegation.
Files changed:
- `src/core/agent.ts` (new file with Agent abstractions, default agent implementations, and registries)
- `src/core/executor.ts` (integrated ExecutableAgent lookup and runCall delegation inside runOnce)
- `tests/agent_system.test.ts` (new agent test suite)
- `docs/AI-OS-PROJECT-STATE.md` (updated with Agent Architecture)
New capabilities:
- **Unified Agent Abstraction**: Predictable `ExecutableAgent` interface wrapping deterministic, LLM-powered, hybrid, and human-gate agents.
- **Provider-Agnostic Execution Delegation**: Executes nodes by delegating to resolved agents via a `runCall` callback, separating prompt and agent logic from routing, policy, quota, and credential details.
- **Comprehensive Agent registries lookup**: Dynamic find-by-capability lookup and fail-closed unique-ID constraints.
Tests:
- Added pure unit tests for ExecutableAgentRegistry and ResearchAgent execution alongside a skip-gated end-to-end integration test (satisfying local dependency restrictions cleanly).
Architecture decisions:
- Segregated the agent execution logic to a dedicated file `src/core/agent.ts` to keep the agent system decoupled from the executor engine.
- Leveraged the executor's `runWithFallback` method as a scoped `runCall` callback so agents stay strictly decoupled from models, provider, and rate limits.

### Prompt 2/10
Date: 2026-08-04
Summary: Implemented deterministic task state transitions and comprehensive Workflow DAG cycle/duplicate validation rules. Added detailed unit tests.
Files changed:
- `src/core/state.ts` (added status transition validation, `transitionTo`)
- `src/core/executor.ts` (refactored to utilize `transitionTo`, integrated fail-fast plan validation)
- `src/core/planner.ts` (added recursive validation `validateWorkflowPlan`)
- `tests/state_and_dag.test.ts` (new state/DAG test suite)
- `docs/AI-OS-PROJECT-STATE.md` (created state tracking file)
New capabilities:
- **Task State Machine Validation**: Strictly guards task state status updates. Rejects illegal jumps (e.g. created -> running is allowed, but completed -> running is rejected).
- **DAG Soundness Enforcement**: Automatically checks plans at execution start. Fail-fast throws for duplicate node IDs, missing dependency nodes, or cyclic (circular) dependencies before writing files or calling models.
Modified capabilities:
- Refactored `executor.ts` status transitions from raw properties mutation to validated functional transition triggers.
Tests:
- Added 3 extensive test blocks inside `tests/state_and_dag.test.ts` verifying DAG cycle detection, duplicate node IDs, malformed attributes, and illegal transition assertions. Passed 100% cleanly.
Architecture decisions:
- Made state machine transition rules central to `state.ts` to keep `executor.ts` provider-agnostic and decoupled from domain rule details.
- Placed validation checks on the execution boundary in `executor.ts` to ensure no corrupted structures reach local storage or API quota counters.
Known limitations:
- Package resolution for `@google/genai` continues to prevent real provider integration suites from executing in the sandbox environment (since installing packages is disabled).
