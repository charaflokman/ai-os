# Phase 12 — Execution Semantics & Idempotency: Plan

Status: **COMPLETE — VERIFIED** · Date: 2026-08-02 · Baseline: 809/809 · Final: **817/817 pass, 0 fail**

## Goal

Audit and harden the execution core's delivery semantics: precisely classify each execution window (retry, fallback, recovery, tool loop, crash, interruption), enforce the commit-first invariant on every terminal path, prove the deterministic provider-call bounds, prove quota accounting matches actual executions, prove torn writes and corruption are handled without data loss, and document the honest delivery classification (at-least-once; exactly-once is impossible without a transactional provider interface).

## Audit findings

### F1 — MATERIAL, fixed: failure paths ran side effects BEFORE the state commit

The Phase 7 invariant ("state file is the authoritative commit point; side stores never run ahead of it") was verified on the **success** path (`executor.ts:229` commit before effects) but was **violated on all three terminal failure paths**:

| Path | Old order (violating) | New order (commit-first) |
|---|---|---|
| Blocked (approval required) | trace → audit → **saveState** | **saveState** → trace → audit |
| No-route (no legal candidates) | failure → trace → **saveState** → audit | **saveState** → failure → trace → audit |
| Node failure (all routes failed) | failure → trace → memory → audit → **saveState** | **saveState** → failure → trace → memory → audit |

A crash in the window `[side effects started → saveState]` left audit/trace/memory/failure-ledger claiming a terminal outcome (`node_failed` / `task_finished` / failure record) while `state.json` still said `running` + `inFlight` — precisely the divergence the invariant forbids. Fixed by moving `saveState` ahead of every effect on those paths; the catch path gained a `flushWarnings` (previously the pre-commit `saveState` absorbed effect warnings implicitly).

### F2 — Documented, not a defect: at-least-once node execution

The window `[provider accepted the request → node completion committed]` can duplicate external work on a manual re-run. It is irreducible without a transactional provider API. It is exposed explicitly by the write-ahead `inFlight` marker (`types.ts`), never auto-resumed (no resume command; `status`/doctor surface it), and bounded by re-running only the in-flight node (completed nodes skip at `executor.ts:132`).

### F3 — Documented: retry ambiguity

A retryable transport failure reported AFTER the provider executed re-executes the same request on the same route. Each retried attempt is a real, quota-consuming execution. Bounded by `maxRetries` (default 2); Retry-After honored (`MAX_RETRY_AFTER_MS = 30s`).

### F4 — Documented: fallback after execution

If the primary route fails after executing (F3) or non-retryably, the fallback chain may re-execute the work on another model. Chain length bounded by the legal candidate set (phase-1 catalog: 6 mock routes); primary model excluded from fallbacks (`router.ts:106`).

### F5 — Verified: recovery is bounded and deterministic

`recoveryAttempts ≤ MAX_RECOVERY_ATTEMPTS (2)`; each attempt escalates only the token budget (`recoveryBudget`); counters reset per process run; ledger records accumulate (never lose) across crashes. Locked by phase7 tests + new B1.

### F6 — Verified: quota accounting matches actual executions

Mock providers consume quota synchronously in `complete()` (`mockProvider.ts:384`) — every executed call (retry/fallback/recovery/tool iteration) consumes exactly once; nothing is consumed for failed attempts; `reconcileQuota` applies headers/usage only on the successful route. Locked by phase7 quota test + new B2.

### F7 — Verified: torn writes / corruption

All persisted artifacts use temp+fsync+rename (`atomicStore`); Windows rename retries are bounded (4 attempts, EPERM/EACCES/EBUSY only); syntax corruption fails closed (`corrupted_json_file`), middle-of-array corruption is rejected, and only a valid crash tail is salvaged (phase6 AC tests, re-verified this phase).

### F8 — Verified: no hidden auto-resume

Zero auto-resume paths (`grep` + CLI audit): the CLI has no resume command; `status` prints "لا استئناف تلقائي" for interrupted tasks; re-run is always an explicit, user-visible act (phase6 tests + phase7 test 1 re-verified).

### F9 — Verified: completed nodes never re-execute

`executor.ts:132` skips committed nodes; phase7 test 1 (restart) locks it.

### F10 — Verified: tool surface is deterministic

The shipped `createSafeToolRegistry` registers exactly two tools — `math.evaluate`, `text.token_count` — both pure functions. No network/side-effect tools, so tool replay after a crash is safe by construction; tool-loop iterations bounded by `MAX_TOOL_ITERATIONS = 4`.

## Changes made

1. `src/core/executor.ts` — commit-first on the blocked, no-route, and node-failure terminal paths (see F1 table); added `flushWarnings` to the catch path.
2. `tests/phase7_crash.test.ts` — the "crash in the failure path" poll condition updated to the commit-first contract (state commits before the ledger write; the previous poll asserted the violating order).
3. New `tests/phase12_execution_semantics.test.ts` (8 tests, 3 blocks):
   - **A. Commit-first regression (A1–A3)**: with the first side-store write hung (trace for blocked; ledger for dispatch/execution), the authoritative state is already committed (`status` terminal, `inFlight` null) and the side store is still empty on disk; after release the run completes and the record lands.
   - **B. Deterministic bounds (B1–B3)**: B1 scripted simulation — 3 rounds (initial + 2 recoveries) × 4 calls (2 retryable, 1 non-retryable, 1 success) = exactly 12 calls, per-model `[3, 9]`, ledger phases `[evaluation, recovery, recovery]`, within the composed bound; B2 retry ambiguity — provider really executes then reports NETWORK_ERROR: per-model executions exactly `1 + maxRetries`, each execution consumed one request (quota), node fails with one redacted `execution_failed` record; B3 tool loop — unregistered tool forces every iteration: exactly 5 calls per route then `tool_loop_bound_exceeded` surfaces in the failure record; registry content asserted to be exactly `[math.evaluate, text.token_count]`.
   - **C. Torn-write checklist edges (C1–C2)**: duplicated audit sequence numbers are corruption (verify false, append fails closed); missing final record is a valid crash prefix while a mid-file sequence gap is corruption (never misclassified as a crash tail).

## Exit criteria — status

- Commit-first on every terminal path — **verified** (A1–A3).
- Deterministic provider-call bound (retry × fallback × recovery × tool loop), never infinite — **verified** (B1–B3, plus phase3.1 E1–E3, phase7 crash tests).
- Delivery classification documented honestly (at-least-once, no exactly-once claim) — **verified** (report §5–§8).
- Torn-write/corruption behavior re-verified — **verified** (phase6 AC suite re-run; no new defects).
- Shutdown/interruption: Windows-supported semantics only — **verified** (report §17).
- No security regressions — **verified** (`check:secrets` exit 0; phase11 suite re-run).

## Validation

- `npm test`: **817/817 pass, 0 fail** (809 baseline + 8 new; zero regressions).
- `npm run doctor` exit 0 · `npm run check:secrets` exit 0 · `npm run test:integration` exit 0 (honest skip, no credentials).
- Repo `workspace/` after the final run contains only `.ai-os`.

## Exit gate classification

**COMPLETE — VERIFIED.** One material defect found and fixed (F1); everything else confirmed already-correct and locked by tests; no weakened assertions; no new dependencies; no success-path behavior change.
