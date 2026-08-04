# Phase 9 — Contract & API Stability: Report

Status: **COMPLETE — VERIFIED** · Date: 2026-08-01 · Baseline: 774/774 · Final: **786/786 pass, 0 fail**

## 1. What changed (by file)

### New test file: `tests/phase9_contracts.test.ts` (12 tests, 5 blocks)

- **A. CLI exit-code contract** (4 tests): a single matrix over every command.
  - Success paths exit 0: `start`, `providers`, `models`, `quota`, `status` (human, empty workspace), `status --json` (empty workspace), `clean --dry-run`, `clean`.
  - `status <existing>` exits 0 in both human and `--json` modes.
  - Failure paths exit 1: unknown command, `task` without an objective, `status <missing>` (human + json), `status <corrupted>` (human + json).
  - `doctor` exits 0 on a healthy project skeleton and 1 on a broken one.
  - Closes the Phase 8 F1 loose end: `status --json` on a truly empty workspace exits 0 and emits the healthy versioned report (verified live; now a permanent regression).
- **B. `status --json` shape contract** (2 tests): strict key-set assertions — top level `{generatedAt, health, providers, schemaVersion, tasks, workspace}`, workspace `{active, byStatus, corrupted, interrupted, orphanedRecords, staleTempFiles, totalTasks}`, task views `{health, operational, status, taskId, updatedAt, warnings}`, provider views `{providerId, quota, status}`; with 60 tasks present the list is bounded to `STATUS_JSON_MAX_TASKS` (50).
- **C. Error-class discipline** (2 tests): every registered provider in `createPhase2System()` (6 mock + 5 real: gemini, anthropic, openai, openrouter, local/ollama) classifies a battery of 13 error inputs — plus non-Error inputs (`42`, `null`) — into the closed 12-class set; mock `execute()` failure results carry classified codes (`TIMEOUT`, `PROVIDER_ERROR`, `MALFORMED_RESPONSE`), never free-form strings.
- **D. Retryable classification** (2 tests): `RETRYABLE_ERROR_CLASSES` is exactly `{RATE_LIMIT, TIMEOUT, NETWORK_ERROR, PROVIDER_ERROR}` and the other 8 classes are not retryable; an `AUTH_ERROR` (non-retryable) on the primary route with a `retryPolicy` gets **zero** same-route retries and moves straight to a different-route fallback (`fallbackUsed: true`, `retries: 1` = the fallback hop only). Retry means same route; fallback means different route — enforced.
- **E. Executor error strings** (2 tests): every `providerId/modelId: CODE` segment in a failure trace matches the documented pattern with the code in the closed set (no fabricated codes); a successful fallback trace records the primary's classified error verbatim alongside `fallbackUsed: true`.

## 2. Audit conclusions (no source changes were required)

- `src/providers/types.ts:247` — `ProviderAdapter` is explicit: 9 required members (`providerId`, `providerKind`, `listModels`, `getAccount`, `getCapabilities`, `estimateTokens`, `getQuota`, `healthCheck`, `execute`, `complete`, `classifyError`) plus optional `syncAccount`, `countTokens`, `stream`; Phase 1 `complete()` retained for backward compatibility.
- Error classification is consolidated: the 12 classes live in `types.ts:56`; `retry.ts` selects the 4 retryable classes; `executor.ts` classifies every thrown error via `classifyError` and passes result codes through verbatim; `liveVerify.ts` validates codes against the same set.
- Retry/fallback separation is structural: `callWithRetry` retries on the same route; `runWithFallback` iterates distinct routes and reports `fallbackUsed: index > 0`.
- CLI commands (`start`, `doctor`, `task`, `status`, `providers`, `models`, `quota`, `clean`, `verify`) have consistent exit-code semantics already; the new matrix locks them in.

## 3. Validation

- `npm test`: **786/786 pass, 0 fail** (`p9_full1.log`).
- `npm run doctor` exit 0 · `npm run check:secrets` exit 0 · `npm run test:integration` exit 0 (honest skip, no credentials).
- Repo `workspace/` after the final run contains only `.ai-os`.

## 4. Accepted limitations (documented, not defects)

- The CLI exit-code matrix covers all commands but not every sub-flag combination; per-command flag behavior is covered by phase2.10/2.11/3.0/4/8 tests.
- Real-provider `execute()` is not exercised by the shape contract (no credentials); their classify/health/surface behavior is covered without network (C1, phase2.9, phase2.11).
- Contract stability is enforced by tests, not by a published versioned API module; `STATUS_JSON_SCHEMA_VERSION` remains the only machine-visible version.
