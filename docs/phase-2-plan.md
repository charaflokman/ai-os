# Phase 2 Implementation Plan: Real Provider Integration Layer

Last updated: 2026-07-30

This document outlines the step-by-step technical plan for Phase 2 of AI OS.

## Primary Objective

Transform the Phase 1 `MockProvider` execution plane into a policy-aware **Real Provider Integration Layer** while preserving `MockProvider` instances for offline unit testing and fast test execution.

---

## Architectural Principles for Phase 2

1. **Model-Agnostic & Provider-Agnostic**: The core control plane (Master, Executive, Orchestrator, Router) must interact strictly with the abstract `ProviderAdapter` interface without provider-specific code leaks.
2. **Policy-First & Security-First**: Zero real secrets committed or logged. Strict adherence to provider Terms of Service; no multi-account rate-limit evasion or anti-abuse bypassing.
3. **Quota & Cost Aware**: Differentiate clearly between `ESTIMATED`, `OBSERVED`, `PROVIDER_REPORTED`, and `UNKNOWN` quotas.
4. **Mock-First Testing**: Existing 33 unit tests must remain 100% passing offline without requiring live API keys. Real API tests must live in `tests/integration/` and execute conditionally when credentials are configured.
5. **Incremental Delivery**: Integrate real providers one at a time, verifying each with security audits, doctor checks, unit tests, and fallback tests before proceeding.

---

## Work Packages & Execution Roadmap

### Phase 2.1 — Provider Research & Compliance Matrix (COMPLETED)
- **Deliverables**: `docs/provider-integration-matrix.md`, `docs/phase-2-plan.md`.
- **Status**: Completed.

### Phase 2.2 — Unified Provider Abstraction (`ProviderAdapter`)
- **Deliverables**:
  - Enhanced `ProviderAdapter` interface in `src/providers/types.ts` supporting `getCapabilities()`, `estimateTokens()`, `getQuota()`, `healthCheck()`, `execute()`, and `classifyError()`.
  - Preservation of `MockProvider` complying with the enhanced interface.
- **Acceptance Criteria**:
  - All Phase 1 tests pass without breaking changes.

### Phase 2.3 — Dynamic Capability System
- **Deliverables**:
  - Flexible `CapabilityMap` supporting `reasoning`, `coding`, `research`, `long_context`, `structured_output`, `tool_calling`, `vision`, `web_search`, `fast_response`, `low_cost`, `high_quality`.
  - Dynamic capability updates per model.

### Phase 2.4 — Resource Economist Integration
- **Deliverables**:
  - Updated `ResourceEconomist` calculating token estimates, latency, cost, and telemetry source (`ESTIMATED` vs `PROVIDER_REPORTED`).

### Phase 2.5 — Real Quota & Rate Limit Engine
- **Deliverables**:
  - `QuotaManager` supporting headers-based rate limit tracking (`x-ratelimit-remaining-*`), reset timestamps, and provider-reported credit balances.

### Phase 2.6 — Secure Account Registry & Credential Store
- **Deliverables**:
  - Environment-variable-based credential resolver (`src/core/security.ts` / `src/core/accountRegistry.ts`).
  - Strict security scanner ensuring no keys appear in traces, logs, git, or workspace.

### Phase 2.7 — First Real Provider Integration (Google Gemini) (COMPLETED)
- **Deliverables**:
  - `GeminiProviderAdapter` in `src/providers/gemini/geminiProvider.ts`.
  - Support for `gemini-2.5-flash`, `gemini-2.5-pro`, `gemini-2.0-flash`.
  - Live token counting and usage metadata extraction.
- **Status**: Completed. `GeminiProvider` implements the full `ProviderAdapter` including provider-reported `countTokens()`, usage metadata extraction (prompt/candidate/cached/reasoning tokens), status-first error classification, gated health checks, and quota `UNKNOWN` (never fabricated). `createPhase2System()` wires Gemini into `ProviderRegistry`, `ModelRegistry`, and `AccountRegistry` alongside all Phase 1 mocks. Gemini keys (`AIza-...`) are detected by `SecurityScanner` and redacted by `redactSecrets`. Live integration tests in `tests/integration/gemini/` (skipped without `GEMINI_API_KEY`). See `docs/gemini-integration.md`.

### Phase 2.8 — Smart Router & Fallback Engine Integration
- **Deliverables**:
  - Router integration seamlessly switching between Real Providers and Mock/Local fallbacks based on policy status, quota availability, and model fit.
- **Status**: Phase 2.8A (Hardening & Router/Quota Integration) COMPLETED. Router now integrates `AccountRegistry` (merged enabled/quota, `min` of rpm/tpm/rpd + earliest reset) and performs quota-aware routing; `UNKNOWN`/null quota is never treated as unlimited. `WorkflowExecutor` switched to the `ProviderAdapter.execute()` path with per-node fallback via `fallbackRoutes`, usage/quota reconciliation (registry sync for mock accounts, `QuotaManager.updateFromHeaders` for `api_key` accounts), secret redaction on all error strings before state/trace writes, resumable state + idempotency, and a per-task execution lock for concurrency safety. CLI supports `--phase2`. Added `tests/phase2.8a_integration.test.ts` (26 tests, A1–A10); `npm test` 394/394, `npm run doctor` all OK, strict secrets clean, live Gemini tests skip without `GEMINI_API_KEY`. See `docs/phase-2.8a-report.md`. PART B (additional real providers) intentionally not started.

Phase 2.8B (Independent Security & Architecture Audit) COMPLETED — **PASS WITH FIXES**. Independent source audit found and fixed 6 real bugs: (1) empty `WorkflowPlan` reported as `completed` (false success) → now `failed`; (2) `success:true` + `finishReason:"error"` or empty content treated as success → now rejected (`finish_reason_error`, `empty_response`, malformed usage); (3) `redactSecrets` missed AWS/GitHub/Slack/JWT/inline Bearer and quoted `password=...` assignments that SecurityScanner flags → patterns added in `src/core/tracing.ts`; (4) `creditsRemaining === 0` was still routable → `hasQuota`/`allocateAcrossRoutes` now return false/skip; (5) post-execution `reconcileQuota` failure could turn a real success into `failed` → wrapped in try/catch (bookkeeping never overrides provider success); (6) CLI exit code stayed 0 for empty/blocked/failed tasks → now `exitCode = 1`. Added `tests/phase2.8b_audit.test.ts` (29 tests, R/F/Q/FB/C/S/CC/M/CLI suites). `npm test` 423/423, doctor all OK, strict secrets clean, live Gemini tests skip without key. See `docs/phase-2.8b-report.md`.

### Phase 2.9 — Additional Real Providers
- **Deliverables**:
  - `AnthropicProviderAdapter` (`src/providers/anthropic/anthropicProvider.ts`).
  - `OpenAIProviderAdapter` (`src/providers/openai/openaiProvider.ts`).
  - `OpenRouterAdapter` (`src/providers/openrouter/openrouterProvider.ts`).
  - `LocalOllamaAdapter` (`src/providers/local/ollamaProvider.ts`).
- **Status**: COMPLETED. All four real providers implemented over fetch (zero new dependencies) with full `ProviderAdapter` semantics: env-only credentials, status-first `classifyError`, provider-reported usage mapping (Anthropic cache tokens, OpenAI reasoning tokens), rate-limit header collection into `metadata.rateLimitHeaders`, secret redaction on every error path, quota `UNKNOWN` never fabricated, and gated health checks (opt-in real network requests). OpenRouter adds `refreshKeyInfo()` (`GET /api/v1/key`) for `PROVIDER_REPORTED` USD balance. Local Ollama requires no key (`authenticationMethod: "local"`). `createPhase2System()` now registers 11 providers (6 mocks + gemini + anthropic + openai + openrouter + local) with UNKNOWN policies (human review gate) and credential refs (local has none). Added `tests/phase2.9_providers.test.ts` (50 tests, A1–J5) incl. multi-provider routing/fallback, plus conditional live integration tests for all four providers (`test:integration:anthropic|openai|openrouter|ollama`). `npm test` 487/487, doctor all OK, strict secrets clean. See `docs/phase-2.9-report.md`.

### Phase 2.10 — Observability, Doctor & CLI Enhancements
- **Deliverables**:
  - CLI `providers`, `models`, `quota` commands in Arabic.
  - `npm run doctor` verifying provider connectivity, credential safety, and policy status.
- **Status**: COMPLETED. CLI gained Arabic `providers` (kind, auth, policy, credential presence — never values, account state, model count), `models` (25 models with context/capabilities/quality), and `quota` (UNKNOWN shown as «غير معروفة (لا يتم اختراع أرقام حصص)»; mock figures and OpenRouter reported balance shown). Unknown commands now exit 1 and advertise the extended command set. Doctor added 4 per-provider checks (17 total): offline connectivity for keyed providers, real localhost probe for Ollama (1.5s), credential safety (presence only), and policy status (UNKNOWN review gate surfaced). Added `tests/phase2.10_cli.test.ts` (14 tests, A1–E2). `npm test` 487/487, doctor all OK, strict secrets clean. See `docs/phase-2.10-report.md`.

### Phase 2.11 — Final Phase 2 Audit & Verification
- **Deliverables**:
  - Comprehensive integration test suite in `tests/integration/`.
  - Phase 2 Audit Report.
- **Status**: COMPLETED. Full-system audit (provider layer → registries → router/executor/fallback → quota → security/redaction → CLI/doctor) found and fixed 10 real bugs with minimal safe changes and a regression test each: CLI unknown-command print (2.10 regression) breaking `task`/`status`; `status` crash on corrupt `state.json`; Anthropic/OpenRouter/Ollama 400+context misclassified as INVALID_REQUEST (now CONTEXT_TOO_LARGE; Ollama model-not-found → MODEL_UNAVAILABLE); Gemini `healthCheck(true)` served from offline cache; executor accepting `totalTokens < outputTokens`; QuotaManager accepting invalid ISO reset headers; `ModelRegistry.getAll()` leaking internal references; `MockProvider` not enforcing disabled accounts (defense in depth). Added `tests/phase2.11_hardening.test.ts` (92 tests, A–M incl. threat-model spot checks T3/T4/T9/T10/T12/T16/T17/T18/T19), fixed a stale import in the Ollama live test, and corrected a 2.9 test that encoded the old buggy classification. `npm test` 579/579, doctor all OK, strict secrets clean, all 5 integration suites skip cleanly without keys. See `docs/phase-2.11-report.md`.
