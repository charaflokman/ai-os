# Phase 9 — Contract & API Stability: Plan

Status: **COMPLETE — VERIFIED** · Date: 2026-08-01 · Baseline: 774/774 · Final: **786/786 pass, 0 fail**

## Goal

Make every public contract (provider adapter, results, errors, core services, CLI) explicit, tested, and backward compatible — so later phases and external consumers can rely on stable shapes.

## Audit (Step B–D): what was found

The contracts were already largely explicit and consistent. No shape changes were required. Remaining gaps were **test** gaps, not code gaps:

| Contract surface | Where it lives | Existing coverage | Gap closed here |
|---|---|---|---|
| Provider adapter (9 required + optional members) | `src/providers/types.ts` | `provider_adapter.test.ts`, `phase2.9`, `phase2.11` | C1: closed-set error discipline across **every registered provider** incl. real ones |
| Result contracts | `types.ts` (`ProviderExecutionResult`, `ProviderStreamResult`, `Usage`, `Quota`, `ProviderHealth`) | `provider_adapter.test.ts` | C2: mock result errors always carry classified codes |
| Error contract (12 classes) | `types.ts:56`, `retry.ts:13` | per-provider classify tests | C1 (closed set), D1 (retryable set is exactly 4 classes) |
| Retry = same route; fallback = different route | `executor.ts` `runWithFallback` / `callWithRetry` | `phase3.1` E1–E3 | D2: non-retryable class with a retryPolicy still gets zero same-route retries |
| Executor error strings `providerId/modelId: CODE` | `executor.ts:351,504` | trace-error regex checks in phase2.8b/3.1 | E1: every error segment in failure traces matches the pattern and the code is in the closed set |
| CLI commands + exit codes | `src/cli/index.ts` | phase2.10, phase2.11, phase3.0, phase4 | A: full exit-code matrix (8 success paths × 0, 6 failure paths × 1, doctor 0/1) |
| `status --json` versioned schema | `src/core/ops.ts` | phase8 F1–F4 | B: strict key-set shape + 50-task bound |

## Changes made

- **New test file `tests/phase9_contracts.test.ts` (12 tests, 5 blocks)**:
  - A. CLI exit-code contract — every command, success and failure paths; resolves the Phase 8 loose end (F1 exit code) with a dedicated regression that asserts `status --json` on an empty workspace exits 0.
  - B. `status --json` strict shape — exact key sets for top-level/workspace/task/provider views; `tasks` bounded to `STATUS_JSON_MAX_TASKS` (50) with 60 tasks present.
  - C. Error-class discipline — all 11 registered providers (6 mock + 5 real) classify a battery of 13 inputs into the closed 12-class set; mock result errors carry classified codes, never free-form strings.
  - D. Retryable classification — `RETRYABLE_ERROR_CLASSES` is exactly `{RATE_LIMIT, TIMEOUT, NETWORK_ERROR, PROVIDER_ERROR}`; `AUTH_ERROR` with a retryPolicy performs zero same-route retries and moves straight to a different-route fallback.
  - E. Executor error strings — failure-trace segments match `providerId/modelId: CODE message` with codes in the closed set (no fabricated codes); successful fallback traces record the primary's classified error verbatim plus `fallbackUsed: true`.
- **No source changes required** — the audit found the existing contracts already satisfy §9.1–§9.5.

## Exit criteria (§9.1–§9.5) — status

- §9.1 Provider contract explicit & tested — **verified** (types.ts:247 + C1/C2 + provider_adapter tests).
- §9.2 Result contracts stable & tested — **verified** (shape + B1/B2 key sets).
- §9.3 Error contract consistent across router/quota/executor/tools/CLI — **verified** (C1, D1, E1; `POLICY_BLOCK`/`QUOTA_EXHAUSTED` surfaced through policy/quota layers per phase2/5 tests).
- §9.4 Core contracts (Router/QuotaManager/Policy/ToolRegistry/Persistence/Audit/Memory/FailureLedger) — **verified** (existing suite: routing_and_quota, quota_manager, phase3.1, phase6, phase5, phase8).
- §9.5 CLI contract + exit codes — **verified** (A1–A4 matrix).

## Validation

- `npm test`: **786/786 pass, 0 fail** (774 baseline + 12 new).
- `npm run doctor` exit 0 · `npm run check:secrets` exit 0 · `npm run test:integration` exit 0 (honest skip, no credentials).
- Repo `workspace/` after the final run contains only `.ai-os`.

## Exit gate classification

**COMPLETE — VERIFIED.** No residual defects; no new dependencies; no weakened assertions.
