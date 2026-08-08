# AMADEUS — MASTER ARCHITECTURE & SYSTEM BLUEPRINT
**Version:** 1.0.0
**Phase:** Phase 01 — Architecture Research & Target Blueprint
**Status:** DESIGN COMPLETE (APPROVED CONTRACT)

---

## 1. Executive Summary

Amadeus is the next-generation, local-first, privacy-aware, provider-agnostic AI Operating System / Desktop Environment. Built as the direct evolution of the foundation laid in Amadeus v0.1.1 (the "AI OS" prototype), the platform transforms standard multi-agent systems from mere execution scripts into a highly integrated, resource-aware Desktop Platform.

Amadeus integrates personal intelligence capabilities (the `JARVIS` core) with specialized multi-agent teams, flexible local and cloud model routing, granular sandbox controls, isolated browser automation, and localized device interaction. By adopting a local-first paradigm, Amadeus is designed to degrade gracefully, remaining functional in offline, low-resource, or quota-exhausted environments.

This Master Architecture & System Blueprint defines the rigorous technical contract, component boundaries, data models, security matrices, and migration paths to guide the development of Amadeus from v0.1.1 to full production.

---

## 2. Current Architecture Audit

This section documents the state of the codebase as of v0.1.1, identifying what is actually implemented, what exists only as an interface, and what is currently a mock.

### 2.1 Audit Summary Matrix

| Subsystem / Component | Current Implementation Status in v0.1.1 | Technical Classification | Recommendation |
| :--- | :--- | :--- | :--- |
| **Daily Mission Intake** | Implemented as adaptive text-based interview with Arabic localization (`src/core/intake.ts`). | KEEP | EXTEND (Add visual form fields and speech) |
| **Model Router** | Implemented capability-aware, cost-aware deterministic routing with fallback (`src/core/router.ts`). | KEEP | REFACTOR (Dynamic latency / quota telemetry) |
| **Workflow / DAG Engine** | Fully implemented JSON-validated DAG planner and state machine executor with task locks (`src/core/planner.ts`, `src/core/executor.ts`). | KEEP | EXTEND (Parallel node execution) |
| **State & Durability** | Implemented write-ahead logging (`inFlight`), atomic file writes with fsync, and tamper-evident cryptographic audit trails (`src/core/audit.ts`). | KEEP | KEEP |
| **Provider Registry** | Multi-provider registration (`src/core/providerRegistry.ts`) with live credential resolution (`src/core/credentialResolver.ts`). | KEEP | EXTEND (Ollama & llama.cpp dynamic profiling) |
| **Mock Providers** | Mock catalogs and responses (`src/providers/mockCatalog.ts`, `mockProvider.ts`). | KEEP | OPTIONAL (Development and unit testing fallback) |
| **Production Providers** | Direct API adapters for Gemini (`src/providers/gemini`), Anthropic (`src/providers/anthropic`), OpenAI (`src/providers/openai`), OpenRouter (`src/providers/openrouter`). | KEEP | KEEP |
| **Ollama integration** | Basic local endpoint provider (`src/providers/local/ollamaProvider.ts`). | EXTEND | REFACTOR (Model pull/delete lifecycle mapping) |
| **Desktop Bridge** | Electron IPC dispatch layer (`desktop/ipc/handlers.ts`) mapping the `DesktopService` (`desktop/service/appService.ts`). | KEEP | EXTEND (Two-way event streaming) |
| **Desktop UI Renderer** | HTML/JS client (`desktop/renderer/`) with Normal/Developer mode system, space-sapphire theme, and Arabic support. | REFACTOR | REPLACE (Modern React/TypeScript + Tailwind frontend) |
| **Local Model Puller** | Mock/skeleton implementation in `src/core/localModels.ts`. | INCOMPLETE | REPLACE (Robust system-level downloader) |
| **Secret Store** | Registry containing environment variable names only (`src/core/credentialStore.ts`). | KEEP | EXTEND (Native Windows DPAPI / macOS Keychain integrations) |
| **Agent Registry** | Basic Agent registration with 8 core planner agents (`src/core/agentRegistry.ts`). | KEEP | EXTEND (Declarative custom agents) |
| **Multi-Agent Orchestration** | Sequentially executes steps inside `src/core/agentOrchestrator.ts`. | INCOMPLETE | REPLACE (Mission-driven dynamic Ruflow-style Orchestration) |
| **Shared Memory** | Session memory with atomic file updates (`src/core/sessionMemory.ts`). | KEEP | EXTEND (Long-term semantic vector memory) |
| **Browser / Computer Use** | Non-existent. | NEW | NEW (Isolated Playwright Sandbox) |
| **Skills / Plugins** | Basic schema validation (`src/core/tools.ts`). | INCOMPLETE | REPLACE (Declarative modular SkillRegistry) |
| **Project Hub** | Non-existent. | NEW | NEW (Project discovery, verifier, and sandbox) |
| **Installer / Bootstrapper** | Non-existent. | NEW | NEW (Intelligent bootstrapper installer) |

### 2.2 Core Architectural Assumptions

1. **Node.js Native ESM & TypeScript Strip-Only:** The system runs under Node.js >= 24, utilizing native ESM and strip-only TypeScript execution. There is no pre-compilation step; the app runs directly from source.
2. **Local-First Security Isolation:** Secrets never flow into logs, traces, or LLM contexts. The renderer runs strictly offline, depending on IPC for all actions.
3. **Defense-in-Depth Sanitization:** Agent inputs and outputs are automatically sanitized using `redactSecrets` at the runtime boundary.

---

## 3. Target Architecture

The target architecture transforms Amadeus from a local script coordinator into an independent, modular AI Operating System. The core philosophy is **strict separation of concerns**. No component may bypass other layers: the UI talks only to IPC, IPC delegates to the Desktop Service, the Desktop Service coordinates the Control Plane, and the Control Plane executes tasks via isolated Runtimes.

### 3.1 High-Level Structural Diagram

```
+---------------------------------------------------------------------------------+
|                                 AMADEUS DESKTOP UI                              |
|   +---------------------+   +-------------------------+   +-----------------+   |
|   | Dashboard / Monitor |   | Developer / Admin Console |   | Model & Library |   |
|   +---------------------+   +-------------------------+   +-----------------+   |
+----------------------------------------+----------------------------------------+
                                         | (Secure Electron IPC Channel)
                                         v
+---------------------------------------------------------------------------------+
|                                 DESKTOP BRIDGE                                  |
|   +-------------------------------------------------------------------------+   |
|   |         Desktop AppService Layer (Wraps Core via Clean ViewModels)      |   |
|   +------------------------------------+------------------------------------+   |
+----------------------------------------|----------------------------------------+
                                         v
+---------------------------------------------------------------------------------+
|                                  CONTROL PLANE                                  |
|    +-----------------------------------------------------------------------+    |
|    |                             JARVIS CORE                               |    |
|    |  +-----------------------------------------------------------------+  |    |
|    |  |                      Mission Intelligence                       |  |    |
|    |  +--------------------------------+--------------------------------+  |    |
|    |                                   |                                   |    |
|    |                                   v                                   |    |
|    |  +--------------------------------+--------------------------------+  |    |
|    |  |                Ruflow-Style Orchestrator / DAG                 |  |    |
|    |  +--------------------------------+--------------------------------+  |    |
|    +-----------------------------------|-----------------------------------+    |
|                                        v                                        |
|    +-----------------------------------+-----------------------------------+    |
|    |                         RESOURCE & SECURITY                           |    |
|    |  +-------------------+  +-------------------+  +-------------------+  |    |
|    |  |   Model Router    |  |  Security Engine  |  |   Quota Manager   |  |    |
|    |  +---------+---------+  +---------+---------+  +---------+---------+  |    |
|    +------------|----------------------|----------------------|------------+    |
+-----------------|----------------------|----------------------|-----------------+
                  |                      |                      |
                  v                      v                      v
+-----------------+----------------------+----------------------+-----------------+
|                                 EXECUTION PLANE                                 |
|    +-----------------------------------------------------------------------+    |
|    |                            AGENT REGISTRY                             |    |
|    |  +--------------------+  +--------------------+  +-----------------+  |    |
|    |  |   Coding Agent     |  |   Research Agent   |  |  60+ Specialized|  |    |
|    |  +---------+----------+  +---------+----------+  +--------+--------+  |    |
|    +------------|-----------------------|----------------------|-----------+    |
|                 |                       |                      |                |
|                 +-----------------------+----------------------+                |
|                                         |                                       |
|                                         v                                       |
|    +------------------------------------+----------------------------------+    |
|    |                          RUNTIMES & SYSTEMS                           |    |
|    |  +--------------------+  +--------------------+  +-----------------+  |    |
|    |  |   Model Runtimes   |  |   Tool Execution   |  | Memory / Vector |  |    |
|    |  | (Ollama, AirLLM..) |  | (Sandbox, Browser) |  |   Store (DB)    |  |    |
|    |  +--------------------+  +--------------------+  +-----------------+  |    |
|    +-----------------------------------------------------------------------+    |
+---------------------------------------------------------------------------------+
```

---

## 4. System Architecture Diagram

This detailed block diagram maps out specific service components, showing how they communicate with each other through strict API contracts.

```
                  +------------------------+
                  |    User Interaction    |
                  +-----------+------------+
                              |
                              v
                  +------------------------+
                  |    Amadeus Desktop     |
                  |     (Renderer UI)      |
                  +-----------+------------+
                              | (Secure IPC Call)
                              v
                  +------------------------+
                  |     Desktop Service    |
                  |     (AppService.ts)    |
                  +-----------+------------+
                              |
                              v
                  +------------------------+
                  |      JARVIS Core       |
                  |    (Coordinator)       |
                  +-----+-----+-----+------+
                        |     |     |
        +---------------+     |     +----------------+
        |                     v                      |
+-------v-------+     +-------v-------+      +-------v-------+
|  Model Router |     | Orchestrator  |      | Security Gate |
| (Selection)   |     |  (DAG Engine) |      | (Permissions) |
+-------+-------+     +-------+-------+      +-------+-------+
        |                     |                      |
        v                     v                      v
+-------v-------+     +-------v-------+      +-------v-------+
| ModelRegistry |     | AgentRegistry |      | Tool Broker   |
| (Capability)  |     | (Custom LLMs) |      |  (Sandboxed)  |
+-------+-------+     +-------+-------+      +-------+-------+
        |                     |                      |
        +--------------+------|------+---------------+
                       |      |      |
                       v      v      v
                  +------------------------+
                  |    Execution Engine    |
                  |  +------------------+  |
                  |  |  Local Runtimes  |  |
                  |  | (Ollama, AirLLM) |  |
                  |  +------------------+  |
                  |  |  Cloud Adapters  |  |
                  |  |  (Direct APIs)   |  |
                  |  +------------------+  |
                  +-----------+------------+
                              |
                              v
                  +------------------------+
                  |  Local Storage / DB    |
                  | (SQLite, Trace, Files) |
                  +------------------------+
```

---

## 5. Component Map

The technical layout maps existing files and classes to their responsibilities under the new, unified Amadeus target structure.

```
[Repository Root]
├── desktop/                         <-- UI and Electron Shell
│   ├── main.ts                      <-- Main Process Entry Point
│   ├── preload.cjs                  <-- Secure IPC Preload Bridge
│   ├── ipc/
│   │   └── contracts.ts             <-- Unified Type Interface for IPC
│   └── service/
│       └── appService.ts            <-- Core/Desktop Bridge Service
├── src/
│   ├── cli/                         <-- Developer CLI Tooling
│   ├── core/                        <-- Amadeus Core Subsystems
│   │   ├── system.ts                <-- Dependency Injector & Bootstrapper
│   │   ├── master.ts                <-- Mission Supervisor (JARVIS Core)
│   │   ├── planner.ts               <-- Ruflow-Style DAG Planner
│   │   ├── executor.ts              <-- DAG Execution Engine
│   │   ├── router.ts                <-- Policy & Quota-Aware Model Router
│   │   ├── agentRegistry.ts         <-- Standardized Agent Registry
│   │   ├── agentOrchestrator.ts     <-- Multi-Agent DAG Orchestrator
│   │   ├── sessionMemory.ts         <-- Unified Shared Memory Store
│   │   ├── tools.ts                 <-- Sandboxed Tool Broker
│   │   ├── localModels.ts           <-- Local Download/Verification Service
│   │   └── audit.ts                 <-- Tamper-Evident SHA-256 Audit Chain
│   └── providers/                   <-- LLM Provider Adapters
│       ├── types.ts                 <-- Unified Provider Interface
│       ├── gemini/                  <-- Gemini Adapter (Cloud & OAuth)
│       ├── anthropic/               <-- Anthropic Adapter
│       ├── openai/                  <-- OpenAI Adapter
│       ├── openrouter/              <-- OpenRouter Adapter
│       └── local/                   <-- Ollama & Llama.cpp Local Adapters
└── docs/                            <-- Technical Memory and Architectural Docs
```

---

## 6. Data Flow

These sequence flows detail how messages and state propagate during mission execution, local bootstrapper installation, and browser agent usage.

### 6.1 Mission Execution Flow

```
User         Amadeus UI        JARVIS         Planner       ModelRouter      Agent      Sandbox Tool
 |               |               |               |               |             |             |
 |---[Input]--->|               |               |               |             |             |
 |               |--[Analyze]-->|               |               |             |             |
 |               |               |--[Req Plan]-->|               |             |             |
 |               |               |<--[Plan DAG]--|               |             |             |
 |               |               |                               |             |             |
 |               |               |-------[Evaluate Next Node]--->|             |             |
 |               |               |<------[Returns Best Model]----|             |             |
 |               |               |                                             |             |
 |               |               |----------------------[Execute Task]-------->|             |
 |               |               |                                             |--[Call Tool]|
 |               |               |                                             |------------>|
 |               |               |                                             |<--[Result]--|
 |               |               |<---------------------[Done / Report]--------|             |
 |               |<--[Result]----|                                                           |
 |<--[Render]----|                                                                           |
```

### 6.2 Bootstrapper Installation Flow

```
User         Bootstrapper      SysDetector     PlanGenerator     Downloader      Verifier      Amadeus App
 |                 |                |                |               |               |              |
 |---[Run Installer]--------------->|                |               |               |              |
 |                 |<--[Sys Info]---|                |               |               |              |
 |                 |------[Gen Profile]------------->|               |               |              |
 |                 |<-----[Install Plan]-------------|               |               |              |
 |                 |                                                 |               |              |
 |                 |------[Download Dependencies / Models]---------->|               |              |
 |                 |<-----[Finished Downloads]-----------------------|               |              |
 |                 |                                                                 |              |
 |                 |------[Verify Hashes / Integrity]------------------------------>|              |
 |                 |<-----[Success]--------------------------------------------------|              |
 |                 |------------------------------------------------------------------------------->|
```

### 6.3 Browser Agent Flow

```
Mission       BrowserAgent     SecurityPolicy     BrowserSession     TargetSite      MemoryStore
  |                 |                 |                 |                 |               |
  |---[Run Step]--->|                 |                 |                 |               |
  |                 |--[Check Scope]->|                 |                 |               |
  |                 |<--[Allowed]-----|                 |                 |               |
  |                 |                                   |                 |               |
  |                 |-----[Execute Action (Navigate/Click)]-------------->|               |
  |                 |<----[Response / Visual Frame]-----------------------|               |
  |                 |                                                                     |
  |                 |-----[Update Context / Log Event]----------------------------------->|
```

---

## 7. Agent Architecture

To prevent hardcoded agents scattered across the codebase, Amadeus adopts a **declarative, dynamic schema** for all agents. Agents are configured via structured metadata, registered in a centralized `AgentRegistry`, and dynamically loaded at runtime.

### 7.1 Unified Declarative Agent Specification

Every agent definition must strictly conform to the following contract:

```typescript
export interface AgentDefinition {
  id: string;                         // Standardized ID e.g., "agent_dev_coding"
  role: string;                       // Plaintext description of the agent's specialization
  kind: "llm" | "deterministic" | "hybrid" | "human_gate";
  capabilities: string[];             // E.g. ["coding", "refactoring", "syntax_check"]
  requiredModelCapabilities: string[]; // Capabilities required from the model (e.g. ["tool_calling"])
  toolAllowlist: string[];            // IDs of specific tools this agent is authorized to request
  permissions: string[];              // E.g. ["read_workspace", "write_workspace"]
  defaultModelHint: string;           // Fallback preferred model identifier
  memoryPolicy: {
    scope: "task" | "mission" | "persistent";
    readPermissions: string[];
    writePermissions: string[];
  };
  inputContract: Record<string, any>;  // JSON schema validating acceptable inputs
  outputContract: Record<string, any>; // JSON schema validating produced outputs
}
```

### 7.2 Core Agent Registries

The system initializes with two registries:
1. **System Agent Registry:** Immutable definitions of core OS components (Orchestrator, Research, Verification, Human Gate, Writing/Editorial).
2. **User Agent Registry (`agents.json`):** Dynamic user-configured agents with custom models, system prompts, and tool sets. Both are managed through the centralized `AgentRegistry` interface to guarantee no phantom inventory exists.

---

## 8. Model Runtime Architecture

The Model Runtime Layer isolates provider credentials and execution logic from high-level agent orchestration. The `ModelRuntimeManager` acts as an extensible abstraction layer over local runtimes and cloud APIs.

```
                    +-----------------------------+
                    |    ModelRuntimeManager      |
                    +--------------+--------------+
                                   |
         +-------------------------+-------------------------+
         |                         |                         |
         v                         v                         v
+--------v--------+       +--------v--------+       +--------v--------+
|  Ollama Adapter |       | AirLLM Runtime  |       |  Cloud Adapters |
|  (Local server) |       |  (Sequential)   |       |  (REST Client)  |
+-----------------+       +--------+--------+       +-----------------+
                                   |
                                   v
                          +--------v--------+
                          | Sequential VRAM |
                          |  Layer Cache    |
                          +-----------------+
```

### 8.1 Sequential Layer Inference (AirLLM Integration)

For commodity systems lacking massive VRAM (e.g., executing 70B models on 8GB VRAM), Amadeus reserves space for the **AirLLM sequential execution runtime**.
- **Mechanism:** AirLLM loads model layers sequentially from disk/SSD to GPU memory, executing inference layer-by-layer and unloading them immediately.
- **Cache & Prefetching:** Runtimes prefetch the next sequential layer blocks into RAM while the current layer is executing inside GPU threads.
- **Trade-offs:** Significantly increases latency (by 10x-50x) but enables full execution of massive frontier models locally on consumer hardware.

---

## 9. Model Routing Architecture

The `ModelRouter` is the intelligent traffic controller of Amadeus. It receives task requirements, applies strict compliance and resource filters, and scores candidate configurations.

```
Task Difficulty & Requirements
            |
            v
+-----------v-----------+
|  Capability Filter    |  <-- Checks if model supports required capabilities
+-----------+-----------+
            |
            v
+-----------v-----------+
|    Privacy Filter     |  <-- Enforces LOCAL_ONLY settings when applicable
+-----------+-----------+
            |
            v
+-----------v-----------+
|   Compliance Filter   |  <-- Rejects PROHIBITED or UNAPPROVED routes
+-----------+-----------+
            |
            v
+-----------v-----------+
|  Performance Ranker   |  <-- Analyzes latency, reliability, cost, and quota
+-----------+-----------+
            |
            v
    Selected Model
```

### 9.1 Multi-Dimensional Scoring Function

For each candidate configuration, a performance score is computed to select the optimal model:

$$\text{Score} = w_q \cdot Q - w_t \cdot T - w_l \cdot L - w_c \cdot C - w_r \cdot R$$

Where:
- $Q$ = Historical Expected Quality (derived from execution evaluations).
- $T$ = Estimated token usage.
- $L$ = Expected model latency.
- $C$ = Expected execution cost (USD).
- $R$ = Risk factor (dependency on external networks, untrusted third parties).
- $w_x$ = Weight matrices adjusted dynamically by the active user mode (e.g. `fastest` sets $w_l$ high; `production_grade` sets $w_q$ high).

---

## 10. Memory Architecture

Amadeus implements a multi-tiered, scoped memory system with strict permission boundaries to prevent data leaks or context bloat.

```
+---------------------------------------------------------------------------------+
|                                 MEMORY SUITE                                    |
|   +-----------------------+-----------------------+-------------------------+   |
|   |  User Memory (Public) |   Project Memory      |   Mission Memory        |   |
|   |  (Semantic Facts)     |   (Source Metadata)   |   (Current DAG context) |   |
|   +-----------------------+-----------------------+-------------------------+   |
|   |  Task Memory          |   Agent Memory        |   Decision Memory       |   |
|   |  (Node Output)        |   (Private History)   |   (Router history)      |   |
|   +-----------------------+-----------------------+-------------------------+   |
|   |  Skill Memory         |   Workflow History    |   Model Perf. Memory    |   |
|   |  (Learned Workflows)  |   (DAG executions)    |   (Telemetry stats)     |   |
|   +-----------------------+-----------------------+-------------------------+   |
+---------------------------------------------------------------------------------+
```

### 10.1 Memory Gating & Permissions

All memory transactions are scrutinized by the Memory Guard:
- **CanRead / CanWrite Scopes:** Agents can read only their authorized scope. For example, `ResearchAgent` has no access to `UserMemory (SENSITIVE)`.
- **Retention Profiles:** Task memory is cleared immediately upon workflow completion. Project memory persists in the active workspace. User semantic facts remain permanently in the local vector database.
- **Fail-Closed Redaction:** All writes pass through a streaming redaction filter (`redactSecrets`), stripping API keys and passwords before saving.

---

## 11. Browser & Computer Use Architecture

Operating local user interfaces and browsing web pages is sandboxed to guarantee security and maintain compliance.

```
                    +------------------------+
                    |     BrowserManager     |
                    +-----------+------------+
                                |
         +----------------------+----------------------+
         |                                             |
         v                                             v
+--------v--------+                           +--------v--------+
| Playwright Pool |                           | Session Isolator|
| (Local sandbox) |                           | (Cookies/Cache) |
+-----------------+                           +-----------------+
         |                                             |
         +----------------------+----------------------+
                                |
                                v
                    +-----------v------------+
                    |    Security Enforcer   |
                    | (Least privilege rule) |
                    +------------------------+
```

### 11.1 Sandbox and Session Isolation

- **Isolated Browser Profiles:** Every mission creates a distinct, temporary Chromium profile under `workspace/task_id/browser/`. Cookies, local storage, and history are isolated and destroyed upon task completion.
- **Credential Protection:** Agents are blocked from reading the local browser's parent credential manager. Cookies containing sensitive user sessions are never shared with LLMs.
- **Action Blocking:** The runtime intercepts visual inputs, blocking access to restricted domains (e.g., local administrative screens, private network configurations).

---

## 12. Omni Multimodal Architecture

Amadeus supports multiple input types natively using provider-neutral adapters.

```
                    +-----------------------------+
                    |    Multimodal Intake Layer  |
                    +--------------+--------------+
                                   |
         +-------------------------+-------------------------+
         |                         |                         |
         v                         v                         v
+--------v--------+       +--------v--------+       +--------v--------+
|  Text & Code    |       | Vision & Images |       | Audio & Voice   |
+-----------------+       +-----------------+       +-----------------+
```

### 12.1 Provider-Neutral Content Formats

Instead of passing vendor-specific payloads, the intake layer formats multimodal elements into a standardized schema:

```json
{
  "mime_type": "image/png",
  "data_format": "base64",
  "content": "iVBORw0KGgoAAAANSUhEUgAAAAUA...",
  "bounding_box_hint": null
}
```

This data is translated into appropriate formats by specific target providers (e.g. Gemini Content Parts or Anthropic Vision blocks) at the call boundary.

---

## 13. Skills & Plugin Architecture

Skills are reusable task blocks. Plugins are system extensions. Tools are atomic API calls. All are governed by the permission system.

```
+---------------------------------------------------------------------------------+
|                                SKILL SUBSYSTEM                                  |
|   +--------------------------+  +-------------------+  +--------------------+   |
|   |      SkillRegistry       |  |  SkillInstaller   |  |  SkillPermissions  |   |
|   +--------------------------+  +-------------------+  +--------------------+   |
|   |      PluginRegistry      |  |  PluginLifecycle  |  |    ToolRegistry    |   |
|   +--------------------------+  +-------------------+  +--------------------+   |
+----------------------------------------+----------------------------------------+
                                         | (Enforces Permission Gate)
                                         v
+---------------------------------------------------------------------------------+
|                                 SYSTEM OS TOOL                                  |
+---------------------------------------------------------------------------------+
```

### 13.1 Permission Gates

No third-party tool has direct filesystem, network, or process access. Tool execution goes through the `ToolExecutionBroker`:
- **Verification Loop:** All actions match against the current agent's `toolAllowlist` and overall system limits (`SYSTEM_ALLOWED_PERMISSIONS`).
- **Audit Trails:** Executions are recorded in the SHA-256 tamper-evident audit trail with automated redactions.

---

## 14. Project Hub Architecture

Amadeus includes a dynamic discovery and runtime sandbox for importing, verifying, and executing external projects.

### 14.1 Discovery and Sandbox Pipeline

```
  +------------------------------------+
  |      https://madeinalgeria.dev     |  <-- Trusted Registry Index
  +-----------------+------------------+
                    |
                    v
  +-----------------v------------------+
  |          ProjectInstaller          |  <-- Downloads package and metadata
  +-----------------+------------------+
                    |
                    v
  +-----------------v------------------+
  |          ProjectVerifier           |  <-- Scans manifest & runs security lint
  +-----------------+------------------+
                    |
                    v
  +-----------------v------------------+
  |          ProjectSandbox            |  <-- Spawns runtime with restricted scope
  +------------------------------------+
```

- **Manifest Contract:** Projects must provide a `manifest.json` outlining their requirements (such as required model capabilities, network domains, and directory paths).
- **Execution:** Runs in an isolated thread or worker process, preventing external projects from accessing private configurations or keys.

---

## 15. Installer & Bootstrapper Architecture

The bootstrapper analyzes system hardware and dynamically generates a personalized installation plan.

```
                                +-------------------+
                                |  System Detection |
                                +---------+---------+
                                          |
                                          v
                                +---------+---------+
                                |  Hardware Profile |
                                +---------+---------+
                                          |
                                          v
                                +---------+---------+
                                | Installation Plan |
                                +---------+---------+
                                          |
                      +-------------------+-------------------+
                      |                                       |
                      v                                       v
            +---------v---------+                   +---------v---------+
            | Minimal Profile   |                   | AI Workstation    |
            | (CPU / Standard)  |                   | (VRAM / Local LLM)|
            +-------------------+                   +-------------------+
```

### 15.1 Core Bootstrap Pipeline

1. **System Detection:** Inspect CPU, RAM, GPU architectures (CUDA, Apple Silicon, Vulkan), Node.js, Python, Git, and network ports.
2. **Hardware Profiling:** Classify system memory and VRAM to determine runtime capabilities.
3. **Plan Generation:** Build a detailed plan (e.g. download Ollama, configure Python packages, fetch tiny models for system use).
4. **Download & Install:** Supports resumable HTTP downloads, showing progress and ETAs while capturing raw error logs.
5. **Verification & Launch:** Verifies file hashes, configures the local configuration database, and launches the Amadeus core.

---

## 16. Security Model

Security is built directly into every layer of the platform, following the principle of **least privilege**.

### 16.1 Isolation Matrix

| Actor / Component | Filesystem Scope | Network Access | Process Spawning | Credential Access |
| :--- | :--- | :--- | :--- | :--- |
| **System Agents** | Full workspace | Allowed (Local only) | Forbidden | Opaque references only |
| **User Agents** | `workspace/task_id/` | Blocked by default | Forbidden | Blocked |
| **Plugins** | None | Allowed (Allowlist only) | Forbidden | Blocked |
| **Tools** | `workspace/task_id/sandbox/`| Blocked | Forbidden | Blocked |
| **Browser Runner** | `workspace/task_id/browser/`| Full (Isolated) | Forbidden | Blocked |
| **External Projects**| `workspace/project_id/` | Allowed (Metadata only) | Forbidden | Blocked |

### 16.2 Credential Isolation

- Clear separation between credentials and code. Values are loaded into temporary memory only.
- Local secret stores use secure system keychains (Windows DPAPI, macOS Keychain, Linux Secret Service) to encrypt keys on disk.

---

## 17. Storage Model

Storage directories are carefully separated to simplify system updates and protect private user data.

```
[System User Directory (e.g. C:\Users\Username\.amadeus or ~/.amadeus)]
├── config/                 <-- Configuration databases (SQLite)
├── secrets/                <-- Encrypted keychain or secret store files
├── cache/                  <-- Models, downloads, temporary web cache
└── workspace/              <-- Project files, tasks, evidence, and traces
    └── task_20260730_0001/
        ├── state.json
        ├── plan.json
        ├── traces/
        └── artifacts/
```

- **Persistence Boundaries:** Deleting the Amadeus application does not delete user data or local models, which are safely isolated in the user's directory.
- **Cache vs. State:** Large downloads (e.g., model weights) reside in a shared system cache directory. Workspace outputs (reports and artifacts) are written to permanent user folders.

---

## 18. Update & Uninstall Model

System lifecycles are deterministic and designed to protect your data.

```
  [Install]   -->   [Run]   -->   [Update]   -->   [Rollback]
      |                                                |
      +-----------------<---[Uninstall]----------------+
```

### 18.1 Key Policies

- **Updates:** App binaries and configuration databases are upgraded automatically. The system runs SQLite migrations cleanly, without corrupting user workspace folders.
- **Rollbacks:** The database maintains structural backups before migrations. If an update fails, the system rolls back to the previous stable state.
- **Uninstallation:** Users can choose between a standard uninstall (removing only application files) or a complete purge (deleting local models and history).

---

## 19. UI Architecture

The Amadeus user interface is designed as an interactive, highly responsive dashboard with a unified space-sapphire aesthetic.

```
+---------------------------------------------------------------------------------+
|                                 AMADEUS DASHBOARD                               |
|   +---------------------+   +-------------------------+   +-----------------+   |
|   |  Mission Workspace  |   |    System Monitor       |   |   Agent Deck    |   |
|   |  (Adaptive forms)   |   |   (Hardware telemetry)  |   |  (Customizers)  |   |
|   +---------------------+   +-------------------------+   +-----------------+   |
|   |  Model Center       |   |    Command Palette      |   |   Settings      |   |
|   |  (Installer / Pull) |   |    (Instant actions)    |   |  (Local/Cloud)  |   |
|   +---------------------+   +-------------------------+   +-----------------+   |
+---------------------------------------------------------------------------------+
```

### 19.1 Design System & Interface

- **Visual Theme:** Scientific workstation aesthetic inspired by retro-futuristic AI consoles. Deep slate backgrounds, neon-cyan highlights, warm orange warning states, and smooth 180ms ease-of-use transitions.
- **No Direct Core Binding:** The renderer operates fully offline. It communicates exclusively via serializable IPC channels, displaying real-time telemetry from the underlying service layer.

---

## 20. Dependency Strategy

Every external dependency must be evaluated against strict criteria to minimize platform risk.

### 20.1 Approved Dependency List

| Dependency | Purpose | Platform Compatibility | Maintenance / Security Risk | Replaces Native Implementation? |
| :--- | :--- | :--- | :--- | :--- |
| **@google/genai** | Official Google Gemini Client | All Platforms | Low (Official SDK) | Yes (Required for complex Gemini API) |
| **sqlite3 / better-sqlite3** | Configuration & Memory storage | All Platforms (Prebuilds required) | Low (Industry Standard) | Yes (Replaces complex filesystem indexer) |
| **playwright-core** | Sandboxed browser automation | All Platforms | Low (Maintained by Microsoft) | Yes (Replaces custom CDP implementations) |
| **keytar** | System Keychain helper | All Platforms | Medium (Requires native compilation) | Yes (Replaces insecure plaintext storage) |

---

## 21. Migration Strategy

The migration path from Amadeus v0.1.1 to the target architecture is designed to maintain continuity without breaking existing workflows.

```
v0.1.1 Prototype State (Current)
           |
           v [Step 1: Scaffolding and DB Migration]
Establish centralized SQLite database for telemetry, keeping raw state in workspaces.
           |
           v [Step 2: Additive Component Upgrades]
Incorporate the dynamic AgentRegistry alongside the existing sequential executor.
           |
           v [Step 3: Frontend Transition]
Deploy the modern TypeScript renderer, routing all interactions through appService.ts.
```

---

## 22. Risk Register

| Risk | Impact | Probability | Mitigation Strategy |
| :--- | :--- | :--- | :--- |
| **Local VRAM limits** | High | High | Integrate sequential layer execution (AirLLM) and fall back gracefully to smaller models. |
| **Security sandbox leaks** | Critical | Medium | Run browser automations and tools in separate processes with restricted directory access. |
| **API quota exhaustion** | Medium | High | Enforce smart local fallbacks and allow users to manage keys easily. |
| **Native compilation errors** | High | Medium | Use pre-compiled packages or pure JS alternatives (such as `better-sqlite3` prebuilds). |

---

## 23. Technical Debt in v0.1.1

1. **Plaintext Environment Variables:** Secrets are loaded via process environment variables instead of secure keychains.
2. **Sequential DAG execution:** The task orchestrator runs steps one by one, even when they could run in parallel.
3. **No task-level cancellation:** Processes can only abort at the provider connection level, not at the high-level workflow level.
4. **Offline UI limitations:** The renderer runs entirely in a single monolithic script file, which is difficult to maintain.

---

## 24. Implementation Roadmap (Phases 01-12)

The execution roadmap outlines the systematic path to build, test, and deliver the production-grade Amadeus AI Operating System.

### Phase 01: Master Architecture (This Phase)
- **Prerequisites:** Complete repository audit.
- **Affected Files:** `docs/AMADEUS-MASTER-ARCHITECTURE.md` (new).
- **New Components:** None.
- **Tests:** Static document linting.
- **Acceptance Criteria:** Validated, approved architectural contract.

### Phase 02: Amadeus UI/UX + Design System
- **Prerequisites:** Phase 01 completion.
- **Affected Files:** `desktop/renderer/` (all files).
- **New Components:** Space-Sapphire React component library.
- **Tests:** Headless UI render tests and screenshot verification.
- **Acceptance Criteria:** 100% interactive, theme-consistent responsive UI.

### Phase 03: Intelligent Installer / Bootstrapper
- **Prerequisites:** Phase 02 completion.
- **Affected Files:** `src/core/localModels.ts`, `desktop/main.ts`.
- **New Components:** System-profile analyzer and downloader.
- **Tests:** Hardware detection accuracy tests and downloader retry tests.
- **Acceptance Criteria:** Dynamic installation plans execute successfully with rollback support.

### Phase 04: Model Runtime Layer + AirLLM
- **Prerequisites:** Phase 03 completion.
- **Affected Files:** `src/providers/local/`, `src/core/localModels.ts`.
- **New Components:** AirLLM layer loader and Ollama runner.
- **Tests:** Memory footprints verified below target VRAM thresholds.
- **Acceptance Criteria:** Execution of large models on limited consumer hardware.

### Phase 05: Model Registry + Intelligent Router
- **Prerequisites:** Phase 04 completion.
- **Affected Files:** `src/core/router.ts`, `src/core/modelRegistry.ts`.
- **New Components:** Scoring logic and latency tracking.
- **Tests:** Fallback routing and capability verification.
- **Acceptance Criteria:** Selects optimal local or cloud model based on real-time performance.

### Phase 06: Agent Registry + Specialized Agent Packs
- **Prerequisites:** Phase 05 completion.
- **Affected Files:** `src/core/agentRegistry.ts`, `agents.json`.
- **New Components:** Dynamic agent registry store.
- **Tests:** JSON validation of agent input/output contracts.
- **Acceptance Criteria:** Register and execute custom agents without restarting the system.

### Phase 07: Multi-Agent Orchestration
- **Prerequisites:** Phase 06 completion.
- **Affected Files:** `src/core/agentOrchestrator.ts`, `src/core/executor.ts`.
- **New Components:** Parallel DAG scheduler.
- **Tests:** Task parallel execution and dependency graph tests.
- **Acceptance Criteria:** Safe parallel execution of DAG tasks.

### Phase 08: Shared Memory + Learning
- **Prerequisites:** Phase 07 completion.
- **Affected Files:** `src/core/sessionMemory.ts`.
- **New Components:** Vector database integration and search service.
- **Tests:** Semantic search precision and retrieval latency tests.
- **Acceptance Criteria:** High-fidelity memory recall with proper user permission checks.

### Phase 09: Browser + Computer Use
- **Prerequisites:** Phase 08 completion.
- **Affected Files:** `src/core/tools.ts`, browser runner.
- **New Components:** Playwright container session isolator.
- **Tests:** UI interaction and sandboxed folder validation.
- **Acceptance Criteria:** Safely automated web actions inside isolated Chromium sessions.

### Phase 10: Omni Multimodal Layer
- **Prerequisites:** Phase 09 completion.
- **Affected Files:** Multimodal converters.
- **New Components:** Voice, Vision, and image parser services.
- **Tests:** Image classification and sound synthesis checks.
- **Acceptance Criteria:** Flawless visual task execution using provider-neutral payload formats.

### Phase 11: Skills + Plugins + Providers + Project Hub
- **Prerequisites:** Phase 10 completion.
- **Affected Files:** `src/core/plugin.ts`.
- **New Components:** App Marketplace Client and Sandbox verifier.
- **Tests:** Manifest compliance verification tests.
- **Acceptance Criteria:** Easily download and execute third-party skills in a sandboxed runtime.

### Phase 12: Full Integration + Security + Performance + Release
- **Prerequisites:** All previous phases.
- **Affected Files:** Core platform build scripts.
- **New Components:** Release pipeline packager.
- **Tests:** Extensive security audits and end-to-end performance benchmarks.
- **Acceptance Criteria:** Complete production-grade release of Amadeus (v1.0.0).

---

## 25. Phase Dependencies

```
Phase 01 [Architecture]
   │
   ├──> Phase 02 [UI/UX] ───────┐
   │                            v
   ├──> Phase 03 [Bootstrapper] ─> Phase 04 [Runtime/AirLLM] ─> Phase 05 [Router]
                                                                      │
   ┌──────────────────────────────────────────────────────────────────┘
   v
Phase 06 [Agent Registry] ──> Phase 07 [Orchestration] ──> Phase 08 [Memory]
                                                                  │
   ┌──────────────────────────────────────────────────────────────┘
   v
Phase 09 [Browser Sandbox] ──> Phase 10 [Omni Layer] ──> Phase 11 [Plugins] ──> Phase 12 [Release]
```

---

## 26. Definition of Done for Every Phase

To graduate from any phase, the codebase must pass these strict criteria:

1. **Compilation & Linting:** 100% of TypeScript compiles without errors. No linter warnings in newly modified files.
2. **Unit & Integration Tests:** Every new component has complete unit and integration tests. System-wide coverage remains above 90%.
3. **Doctor Verification:** `npm run doctor` exits with 0 and shows all checks passing.
4. **Security & Secrets Check:** No private API keys or personal identifiers are written to disk. Run `npm run check:secrets` successfully.
5. **UI & Theme Consistency:** Visual changes are verified using responsive design tests, matching the space-sapphire theme.
6. **Documentation Update:** Update all relevant docs (including `AI-OS-PROJECT-STATE.md` if present) to reflect structural changes.
7. **Clean Version Control:** Verified through `git status --short` and `git diff --stat` to ensure no unintended file modifications exist.
