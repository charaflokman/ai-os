# AMADEUS v0.1.1 — PROJECT STATE & ARCHITECTURE REPORT

Last Updated: 2026-08-04
Release: **v0.1.1 (Branding & Redesign)**
Status: **Branded, Fully Verified**

---

## 1. Executive Summary & Product Vision

**Amadeus v0.1.1** establishes a technically sophisticated, local-first personal AI operating workstation. In this release, we transition from developer-centric tools toward the fully branded **Amadeus Personal AI Operating System**.

Within this paradigm, **JARVIS** serves as the central orchestration core—governing execution, selecting models, and managing secure embedded browser profiles and system-resource telemetry.

Every capability in Amadeus is anchored in robust security boundaries, policy-aware model routers, and rigorous user-controlled autonomy levels.

---

## 2. Complete Architecture Blueprint

The authoritative operational pipeline flows as follows:

```
                  ┌─────────────────────────────┐
                  │            USER             │
                  └──────────────┬──────────────┘
                                 │ Interface & Commands
                                 ▼
                  ┌─────────────────────────────┐
                  │          AMADEUS            │
                  │   (Intelligent Desktop)     │
                  └──────────────┬──────────────┘
                                 │
                                 ▼
                  ┌─────────────────────────────┐
                  │         JARVIS CORE         │
                  │   (Central Intelligence)    │
                  └──────────────┬──────────────┘
                                 │ Policy / Permission Check
                                 ▼
                  ┌─────────────────────────────┐
                  │        Model Router         │
                  │ (Capability & Quota Solver) │
                  └──────────────┬──────────────┘
                                 │
         ┌───────────────────────┼───────────────────────┐
         ▼                       ▼                       ▼
┌─────────────────┐     ┌─────────────────┐     ┌─────────────────┐
│  Local Models   │     │ Cloud Providers │     │ External Agents │
│ (Ollama, HF...) │     │ (Gemini, Claude)│     │ (Trust Gated)   │
└────────┬────────┘     └────────┬────────┘     └────────┬────────┘
         │                       │                       │
         └───────────────────────┼───────────────────────┘
                                 ▼
┌─────────────────────────────────────────────────────────────────┐
│                 Skills, Tools, and Plugins                      │
│ (Credential Isolation, Audit trails, and Secure Sandbox)        │
└────────────────────────────────┬────────────────────────────────┘
                                 ▼
┌─────────────────────────────────────────────────────────────────┐
│                       Embedded Browser                          │
│ (Isolated Profiles, Multi-account sessions, segment cookies)   │
└────────────────────────────────┬────────────────────────────────┘
                                 ▼
┌─────────────────────────────────────────────────────────────────┐
│                 Workflow Orchestration & execution              │
│ (State Transitions, Redacted Traces, Verification Reports)      │
└─────────────────────────────────────────────────────────────────┘
```

---

## 3. Core Subsystems & Technical Contracts

### 3.1. JARVIS Runtime & Configuration (`JarvisCore`)
The JARVIS operator is governed by a dedicated `JarvisConfig` containing selections, system language, and explicit permission gates.
- **Autonomy Levels:**
  - **Manual:** All operations must receive explicit user approval.
  - **Assisted:** Evaluates and prepares workflows; requests user approval prior to execution.
  - **Autonomous:** Automatically executes previously permitted operations within strict sandbox boundaries.
- **Capability Gating:** Before executing memory indexing, browser automation, or tool calling, the system audits settings to prevent silent self-installation or unauthorized API usage.

### 3.2. Local Model Bootstrapping (`LocalModelBootstrap`)
Guides first-run hardware-aware setup dynamically:
- Probes system specs (CPU, RAM, GPU brand, VRAM size).
- Scores hardware capability to prevent downloading bloated models.
- **Defaults Recommend:**
  - *High-end (>12GB VRAM / 32GB RAM Apple Silicon):* `llama3.3` (high capability reasoning/planning).
  - *Mid-range (>6GB VRAM / 16GB Apple Silicon):* `deepseek-r1-8b` (balanced logic and code).
  - *Low-end / CPU-only:* `qwen2.5-coder-7b` or `gemma3-2b` (efficient helper).
- Fully extensible to other runtimes like Ollama, llama.cpp, and Hugging Face.

### 3.3. Multi-Category Model Evaluator (`ModelEvaluator`)
Avoids subjective claims of intelligence, utilizing a 12-dimensional score matrix:
- **Measurable Metrics:** Reasoning, coding, mathematics, research, instruction following, tool usage, context handling, speed, cost, privacy, and reliability.
- **Multiple Category Mapping:** Models are classified across multiple categories (e.g., *Architecture, Planning, Coding, Reasoning, Vision, Tool Use, Browser, General Assistant, Fast/Low Latency, Local/Private, Cost Efficient*). Claude-3-5-Sonnet maps to *Coding, Reasoning, Planning, and Tool Use* simultaneously.

### 3.4. User Profile & Private Behavior Analyzer (`UserBehaviorAnalyzer`)
Supports local learning of preferred providers, task patterns, and styles to adapt output.
- **Fail-closed Privacy:** Strictly requires an explicit opt-in settings flag (`optInLearning: true`). When opted out, no telemetry or behavioral logs are parsed.

### 3.5. Embedded Browser & Service Connections (`EmbeddedBrowser`)
An isolated workspace environment inside the desktop shell:
- **Browser Profiles:** Secure tab and cookie segregation across multiple profiles.
- **Multi-Account Sessions:** Supports logging into separate accounts (e.g., Personal vs. Work) for services like ChatGPT, Claude, and Gemini without session leaks or plaintext credential storage.
- **Onboarding Login Gating:** Guides the user during onboarding to securely sign in through the browser frame directly. Does not attempt CAPTCHA bypasses or automated credentials spoofing.

### 3.6. Non-Blocking Resource Telemetry (`ResourceMonitor`)
A decoupled diagnostic service collecting metrics for:
- CPU and total/used RAM.
- GPU utilization and VRAM allocation.
- Active local model context memory loads and active agent thread counts.
- Run in a background thread to prevent blocking main AI coordination loops.

### 3.7. Workflow Path Visualization (`WorkflowVisualization`)
Provides adapters translating the existing Core DAG `WorkflowPlan` schema into structured interactive circular graph representations, showing nodes, completion states, route bindings (`modelId@providerId`), and execution paths.

---

## 4. Release v0.1.1 Status Matrix

### Implemented Foundations
- [x] **Amadeus Branding & Redesign:** Complete transition of all UI/UX text and styles to the Amadeus Workstation palette.
- [x] **JARVIS Configuration & Core:** `JarvisConfig` schema and permission gating.
- [x] **Hardware-aware Bootstrapping:** Hardware detection and safe recommendation default models.
- [x] **Multi-Category Evaluator:** 12 score dimensions with category mappings.
- [x] **Privacy-Gated User Profile:** Learning behaviors strictly gated behind opt-in settings.
- [x] **Onboarding State Machine:** Structured step transitions (Language -> Intro -> Hardware -> Connect -> Done).
- [x] **Embedded Browser Abstractions:** Segmented browser profiles, multi-account structures, and tabs.
- [x] **Resource Monitor Contracts:** Snapshot schema for system telemetry.
- [x] **Jarvis Mode Registry:** Selectable modes with unique capabilities.
- [x] **Workflow Visualization Adapters:** Dynamic translation of DAG nodes to interactive paths.
- [x] **Unified Settings Store:** Single JSON file managing config, privacy, and appearance.
- [x] **Website Redesign:** Built a dedicated, completely separate `website/` directory featuring Amadeus branding.
- [x] **Metadata Upgrade:** Configured package settings and test suites.

### Future Work (v0.1.2+)
- [ ] Direct integration of Electron WebView sessions with the `EmbeddedBrowser` abstractions.
- [ ] Real-time bindings of the circular renderer dial to the `JarvisModeRegistry` IPC channels.
- [ ] Active local GPU/VRAM measurement metrics utilizing node system bindings (e.g., `nvidia-smi` or macOS frameworks).

---

## 5. Install, Run, and Test Instructions

### Uninstalling Old Local Versions
To clean up old native builds and user workspaces without touching active repository source files:
```bash
# Windows Powershell
Remove-Item -Recurse -Force "$env:APPDATA\Amadeus" -ErrorAction SilentlyContinue

# Unix/macOS
rm -rf ~/.config/Amadeus
```

### Installation of Dependencies
Ensure Node.js >= 24 is active on your machine. Install project workspace packages cleanly:
```bash
# Staged .gitignore already handles node_modules and builds
npm install
```

### Running Targeted Test Suite
To verify the Amadeus features completely:
```bash
# Run the newly added test suite
node --test tests/jarvis_v011.test.ts

# Run other core test modules
npm test
```

### Building/Packaging Desktop Application
To compile and package the standalone Windows Amadeus binary:
```bash
# Build the Electron package
npm run desktop:package
```
