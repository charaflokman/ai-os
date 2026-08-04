# Phase 3 Implementation Plan: Execution & Quality Layer

Last updated: 2026-07-31

This plan is the technical contract for Phase 3 of AI OS. Every gate defines
deliverables and acceptance criteria; each gate lands only when its test suite
is green and the full regression suite plus `npm run doctor -- --strict` and
`npm run check:secrets` remain green.

## Primary Objective

Turn the Phase 2 execution plane into a quality-controlled execution layer:
deterministic execution context, provider-native structured output, a safe
tool loop, streaming, opt-in retries, node dispatch with deferred budgets, a
deterministic evaluator, bounded recovery, a verifiable audit trail, bounded
session memory, workspace hygiene, and provider test hardening — all without
weakening the ProviderAdapter abstraction, provider-agnostic core, CLI exit
codes, fallback behavior, quota reconciliation, or disabled-account
enforcement established in earlier phases.

## Architectural Principles

1. **Provider-Agnostic Core**: routing, execution, evaluation, recovery,
   auditing and memory live in `src/core/`; providers only map the shared
   contract to their native wire formats.
2. **Deterministic & Verifiable**: same inputs produce same prompts, same
   budgets, same verdicts; audit and memory artifacts carry hash chains so
   tampering is detectable.
3. **Bounded Everything**: context, deferred budgets, tool iterations,
   recovery attempts, memory entries, and output sizes all have hard bounds.
4. **Redact First**: no secret ever reaches disk — traces, failures, audits,
   memory, prompts and reports are redacted before persistence.
5. **Opt-In Extensions**: streaming, retries, evaluation/recovery, audit and
   memory are additive; existing behavior (including mock-only offline test
   suites) must stay green without opting in.
6. **Mock-First Testing**: real providers are unit-tested with injected
   transports; live tests stay in `tests/integration/*` and run only with
   credentials.

---

## Gate 3.0 — Security, Accounts, CLI (PASS)

### Scope

- **F. Account/Quota propagation**: `AccountRegistry` subscription, provider
  `syncAccount`, disabled-account enforcement (`POLICY_BLOCK`, no network),
  quota passthrough from registry to providers.
- **O. CLI error redaction**: all CLI error output passes through
  `redactSecrets`; exit codes preserved.
- **N. Doctor `--strict`**: private/ directory scanned for secrets;
  `check:secrets` alias added.

### Deliverables

- `src/core/accountRegistry.ts` (subscribe/notify), `src/providers/types.ts`
  (`syncAccount` contract), `src/core/doctor.ts` (strict mode),
  `src/cli/index.ts` (redacted catch).
- `tests/phase3.0_security.test.ts` — 13 tests.

### Acceptance

- Disabling an account blocks execution without network I/O.
- Registry quota updates reach providers via `syncAccount`.
- `npm run check:secrets` exits 0 with secrets planted outside `private/`.

---

## Gate 3.1 — Execution Context, Structured Output, Tools, Streaming, Retry (PASS)

### Scope

- **A. Context assembly**: token-aware, budget-bounded, priority-ordered,
  Arabic-sectioned prompts; prior outputs injected with truncation.
- **B. Structured output**: provider-native JSON modes with a deterministic
  schema validator gate and fallback/termination on schema violation.
- **C. Safe tool loop**: registry of safe tools (no shell/fs/network),
  allowlist enforcement, bounded iterations, assistant/tool history wiring.
- **D. Streaming**: shared SSE parser, `stream()` on all providers, executor
  `preferStreaming` with same-route execute degradation.
- **E. Retry policy**: opt-in, same-route, distinct from fallback, honoring
  `Retry-After`.

### Deliverables

- `src/core/{contextAssembler,schema,retry,sse,tools}.ts`.
- Executor rewrite: `buildRequest`, `runToolLoop`, `callWithRetry`,
  `streamRoute`, usage/content/schema gates.
- 3.1 capabilities on all five providers (OpenAI reference, OpenRouter,
  Anthropic, Gemini, Ollama) + MockProvider seams (`lastRequest`,
  `nextToolCalls`, `nextRateLimitHeaders`).
- `tests/phase3.1_execution.test.ts` — 18 tests.

### Acceptance

- Full suite 610/610; doctor exit 0; check:secrets exit 0.
- No retries without an explicit `retryPolicy` (Phase 2.11 J tests intact).
- Budget arithmetic never truncates real content (`budgetForModel` = window −
  output − reserve, no input clamp).

---

## Gate 3.2 — Dispatch, Evaluation, Failure Records, Bounded Recovery (PASS)

### Scope

- Node dispatch labels (`dispatchLabel`) and deterministic deferred budget
  allocation (`allocateDeferredBudget`, strict cap).
- Deterministic evaluator: `PASS | FAIL | NEEDS_REVIEW` from secret-leak,
  output-size, success-criteria-coverage and verification-coverage rules.
- Persistent failure ledger (redacted, per-task) and bounded recovery loop
  (max 2 attempts, escalating token budget).

### Deliverables

- `src/core/{dispatch,evaluator,failureRecord}.ts`; executor wiring
  (`evaluate`, `recoveryAttempts`, `deferredBudget` options; `recordFailure`
  on dispatch/execution/recovery/evaluation paths; recovery skips duplicate
  execution records).
- `tests/phase3.2_dispatch.test.ts` — 12 tests.

### Acceptance

- Evaluation is off by default; failures record once per phase; recovery
  honors `MAX_RECOVERY_ATTEMPTS`; deferred budgets are deterministic and never
  exceed `maxTotalTokens ?? expectedInputTokens * 8`.

---

## Gate 3.3 — Structured Audit Trail (PASS)

### Scope

- Append-only JSONL audit per task with SHA-256 hash chain; `verify()`
  detects tampering and reordering; every payload redacted before write.
- Executor events: `mission_started`, `node_started`, `node_evaluated`,
  `recovery_attempted`, `approval_blocked`, `dispatch_failed`,
  `node_completed`, `node_failed`, `task_completed`, `task_finished`,
  `task_interrupted`.

### Deliverables

- `src/core/audit.ts`; executor 8th constructor param + `audit()` helper.
- `tests/phase3.3_audit.test.ts` — 8 tests.

### Acceptance

- `verify()` true on intact trails, false after any line edit or reorder.
- Secrets never appear in `.audit.jsonl` even when embedded in payloads.

### Security fix discovered here

`redactSecrets` had two latent JSON-corruption bugs: an over-greedy
key-value pattern consumed surrounding quotes (e.g. `{"apiKey":"[REDACTED]"}`
→ `{"[REDACTED]}`), breaking `JSON.parse` on any structured payload. Fixed by
splitting into plain-value patterns plus a quote-preserving key-value pass
(`src/core/tracing.ts`), with regression coverage in the 3.3 suite and the
full suite.

---

## Gate 3.4 — Session Memory (PASS)

### Scope

- Bounded per-task memory (max entries, max total chars, oldest evicted),
  redacted writes, stored digest with tamper detection, deterministic Arabic
  `## الذاكرة` section fed into later node prompts.

### Deliverables

- `src/core/sessionMemory.ts`; executor 9th constructor param; memory records
  on completion, failure, dispatch failure and recovery.
- `tests/phase3.4_memory.test.ts` — 7 tests.

### Acceptance

- Bounds enforced deterministically; `verify()` detects tampering; no memory
  files without a store (backward compatible); second node prompt includes
  the first node's outcome.

---

## Gate R — Workspace Hygiene (PASS)

### Scope

- Single shared default root constant; workspace stats; safe cleanup that
  only touches task dirs (`task_*` naming or `state.json` presence); CLI
  `clean` command (dry-run / `--all` / `--older-than`); doctor hygiene check.

### Deliverables

- `src/core/workspace.ts`; `DEFAULT_WORKSPACE_ROOT` applied across
  `state.ts`, `tracing.ts`, `system.ts`, `doctor.ts`, `cli/index.ts`;
  CLI `clean` + `status` size summary.
- `tests/phaseR_workspace.test.ts` — 10 tests.

### Acceptance

- `clean --dry-run` deletes nothing; `--all` removes every task dir but never
  non-task dirs; doctor stays exit-0 with the hygiene check; pre-existing
  debris (2,844 task dirs, 14.4 MB) removed via the new command.

---

## Gate S — Provider Test Hardening (PASS)

### Scope

Fill the remaining coverage gaps on the five real providers without live
credentials: `stream()` end-to-end, tools/toolHistory wire formats,
`syncAccount`/`getAccount` semantics.

### Deliverables

- `tests/phaseS_provider_streaming.test.ts` — 23 tests (SSE for
  Anthropic/OpenAI/OpenRouter, NDJSON for Ollama, SDK-client stubs for
  Gemini; wire-format assertions for tools, tool history and structured
  output on all five; account sync disable/enable with a no-network bomb
  fetch).

### Acceptance

- Streaming aggregates deltas, emits finish/usage/error events, and maps HTTP
  statuses to error classes on every provider.
- Tool request bodies match each provider's native schema; history round-trips
  assistant tool calls and tool results.
- `syncAccount` disables execution network-free and re-enables it; account
  reads are defensive copies.

---

## Validation & Final Report

- Full suite: 670/670 across 151 suites, offline, no credentials.
- `npm run doctor -- --strict` exit 0; `npm run check:secrets` exit 0.
- Integration live tests excluded by glob (`tests/*.test.ts`), intact under
  `tests/integration/`.
- Final deliverable: 22-section FINAL REPORT with acceptance matrix, then
  STOP (no Phase 4 work).
