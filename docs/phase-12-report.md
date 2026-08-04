# Phase 12 — Execution Semantics & Idempotency: Report

Status: **COMPLETE — VERIFIED** · Date: 2026-08-02 · Baseline: 809/809 · Final: **817/817 pass, 0 fail**

## 1. Objective

Classify every execution window of the engine honestly (resume, duplicate execution, crash windows, torn writes, retry, fallback, recovery, provider-success-before-commit, local-commit failure, process termination, restart, tool execution, quota reconciliation); enforce the authoritative-commit invariant on every terminal path; prove the deterministic provider-call bounds; prove quota accounting equals actual executions; prove torn writes and corruption are detected, never silently accepted; document the delivery semantics exactly as implemented — at-least-once, never a claim of exactly-once.

## 2. Baseline

- `npm test` 809/809 pass, 197 suites, 0 fail / 0 skip, exit 0.
- `npm run doctor` exit 0 · `npm run check:secrets` exit 0 · `npm run test:integration` exit 0 (5 suites, 0 tests — **HONEST SKIP**, no credentials present).
- Repo `workspace/` contained only `.ai-os`.
- Prior reports re-checked against code, not trusted (see §18): the Phase 7 report's commit-first claim held for the success path only — the failure paths violated it (fixed in this phase, §5).

## 3. Execution lifecycle

`task creation` (intake → mission/plan persisted) → `runOnce` under the per-task lock → `status=running` + write-ahead `inFlight` marker committed → audit `node_started` → approval gate (blocked path) → difficulty → resource plan → route (primary + fallbacks) → provider request (stream or execute, with same-route retry) → tool loop if enabled → response validation → `reconcileQuota` (successful route only) → **authoritative `state.json` commit** (node completed, `inFlight` cleared) → trace/memory/audit/failure effects → next node → terminal commit (completed / failed / blocked / interrupted) → final effects → report.

Every transition classified as: authoritative state (the `state.json` write), side effects (audit/trace/memory/failure ledger — never authoritative), filesystem writes, network calls, external provider effects, crash points, duplicate-execution points, lost-result points, inconsistent-state points — the full matrix is §4.

## 4. Failure-window matrix

Properties per window: **R** = operation can repeat; **L** = result can be lost; **Sf** = state can claim success when provider failed; **Fs** = state can claim failure when provider succeeded; **Q** = quota can be double-counted; **Ahead** = audit/memory/failure records can run ahead of the authoritative state. All windows verified against current code.

| Window | Event | R | L | Sf | Fs | Q | Ahead | Bound / outcome |
|---|---|---|---|---|---|---|---|---|
| A. before provider request | marker committed, no request sent | yes (node) | no | no | no | no | no | re-run re-executes node; write-ahead marker identifies it (phase6 AC3) |
| B. during provider request | request in flight | yes (node) | no | no | no | no | no | at-least-once on re-run (phase7-1) |
| C. after provider accepts, before response | provider may have executed | yes (node) | no | no | yes (duplicate on re-run) | no (mock consumes per real call) | no | at-least-once; externally observable; no auto-resume (phase7-1) |
| D. after provider success, before state commit | success received, node uncommitted | yes (node) | no | no | yes | no | no | **the** duplicate window — documented §8 (phase7-1) |
| E. during local state commit | atomic temp+fsync+rename | no | no (torn → fail closed) | no | no | no | no | torn write detected, never silently valid (phase6 AC1, phase12 C1–C2) |
| F. after state commit, before trace | success committed | no | effects | no | no | no | no | re-run skips node; trace may be missing (phase7-2) |
| G. after state commit, before memory | same | no | effects | no | no | no | no | committed node never re-executes (phase7-2) |
| H. after state commit, before audit | same | no | effects | no | no | no | no | audit gap ≤ final events; chain still verifies (phase7-2) |
| I. after state commit, before failure record | same | no | effects | no | no | no | no | ledger record may be missing; recovery/durability unaffected (phase7-3) |
| J. during task finalization | between terminal commit and last effects | no | final effects | no | no | no | no | `task_completed` audit may be missing; state terminal (phase7-2) |
| K. during retry | between same-route attempts | yes (attempt) | no | no | yes | no | no | ≤ `maxRetries`; each attempt a real execution (phase12 B2) |
| L. during fallback | between routes | yes (route) | no | no | yes | no | no | primary may have executed; ≤ candidate set (phase12 B1) |
| M. during recovery | between recovery rounds | yes (round) | no | no | yes | no | no | ≤ `recoveryAttempts` (≤2); budget escalates deterministically (phase12 B1, phase7-4) |
| N. during tool execution | tool call in flight | yes (node) | no | no | yes | no | no | tools are pure/deterministic → replay-safe (phase12 B3, §12) |
| O. after tool execution, before node commit | tool done, node uncommitted | yes (node) | no | no | yes | no | no | same as D; tools replay only within the node's at-least-once window |
| P. during quota reconciliation | registry update after success | no | quota sync | no | no | no | no | post-execution bookkeeping never fails the execution; never double-applies (executor.ts:622) |
| Q. after reconciliation, before final commit | node still uncommitted | yes (node) | no | no | yes | no | no | duplicates only within the node window (D) |

Every "Ahead" cell is **no**: this phase fixed the three violating paths (F, G-row blocked, no-route, node-failure — §5) so no audit/memory/failure record can ever precede the state commit.

## 5. Authoritative commit point

Invariant: **side effects must not be able to claim authoritative completion before state commit.** The state store is the sole authoritative execution commit point. Audit of all node lifecycle paths (success, failure, tool calls, retries, fallback, recovery, empty plans, malformed responses, interrupted tasks):

- **Success** (`executor.ts:232`), **interrupted** (`:263`), **empty plan** (`:121`), **task completed** (`:274`): commit-first — already correct.
- **Blocked** (`:159`), **no-route** (`:180`), **node-failure** (`:246`): **violated the invariant** — side effects (trace/audit/memory/failure ledger) ran BEFORE the commit. **Fixed minimally**: `saveState` moved ahead of every effect on these three paths; the catch path gained an explicit `flushWarnings` (previously the pre-commit save absorbed effect warnings implicitly).
- Malformed responses and tool-loop exhaustion terminate through the node-failure path (fixed).
- Regression tests A1–A3 fail on the old ordering and pass on the new (proved by hanging the first side-store write and asserting the committed state + empty store on disk).

## 6. Crash semantics

Crash simulation is deterministic, without process killing (Windows): a provider/side-store call performs its observable effect or never returns; the run promise is abandoned; a FRESH system instance re-runs from the persisted workspace — identical to a manual re-run after a crash. Windows-specific rename/EPERM behavior is bounded: `renameWithRetry` retries at most 4 times on `EPERM`/`EACCES`/`EBUSY` with 50/100/150ms sleeps, then rethrows — no infinite retry (phase6 AC1 + code audit). Outcome per window: see §4. `process.kill`/SIGKILL injection is not supported on Windows and is not claimed.

## 7. Resume semantics

The system does **not** auto-resume: zero auto-resume call sites (`resume`/`autoResume` grep across `src/` matches only comments and read-only status rendering); the CLI has no resume command; `status` prints "لا استئناف تلقائي" and doctor flags interrupted tasks; re-execution is always an explicit caller act. Resume (a manual re-run) executes only genuinely incomplete work: completed nodes skip at `executor.ts:132` (locked by phase7-1 and phase2.8A-23 "re-executing a completed task does not consume extra quota"); pending/running/interrupted/failed/corrupted/partially-committed tasks behave as in phase6 AC3/AC4/AC6/AC7 (marker-based active/interrupted split; corrupted tasks fail closed — never silently resumed). No automatic resume was introduced to make the system appear more reliable.

## 8. Duplicate execution analysis

Window D (plus C, O, Q): **provider success → crash → no local commit → restart → same node re-executes.** Classification: **AT-LEAST-ONCE** for node/provider/tool work in that window. Exactly: from the moment the provider accepts the request until the node completion is committed; plus the retry-ambiguity window (§9) and fallback re-execution (§10).

- Trigger: any crash/termination in the window, or a transport failure after execution (K/L), or a manual re-run.
- Affected operations: provider requests, tool executions (within the node's window; safe because tools are deterministic local operations — §12).
- Duplicate work is externally observable (provider-side quota consumption, route/trace metadata) and bounded (per-node: retries × fallbacks × recoveries × tool iterations — §11).
- No automatic resume exists; replay of completed work is intentionally avoided (skip committed nodes). The write-ahead `inFlight` marker makes the window explicit on disk.

## 9. Retry semantics

RETRY = same route, only for `RATE_LIMIT`/`TIMEOUT`/`NETWORK_ERROR`/`PROVIDER_ERROR`; attempts ≤ `maxRetries` (default 2); exponential backoff with jitter and cap; `Retry-After` honored up to 30s; non-retryable classes move straight to fallback; exhaustion moves to fallback. **Ambiguity documented**: a transport error does not imply the provider did not execute the request — retried attempts are real executions. Proven by phase12 B2 (deterministic simulation: provider executes then reports NETWORK_ERROR → per-model executions exactly `1 + maxRetries`, each consuming one request of quota). Locked also by phase3.1 E1–E3.

## 10. Fallback semantics

FALLBACK = another route (primary model excluded, `router.ts:106`; chain = legal candidate set, phase-1 catalog 6 mock routes). If the primary executed before failing, fallback duplicates external work — **not silently described as exactly-once**. Policy/quota constraints stay enforced: fallback routes are legal candidates; only the successful route is quota-reconciled; `reconcileQuota` is called exactly once per successful route and never double-applies metadata (headers XOR consumption — `executor.ts:622-642`). Locked by phase12 B1, phase2.8A-14/15/16/17.

## 11. Recovery semantics

`evaluate === true` → `evaluateNode` per completion; FAIL with remaining attempts (`recoveryAttempts ≤ MAX_RECOVERY_ATTEMPTS = 2`) → new round with escalated token budget (`recoveryBudget`, deterministic), `recovery` failure record; exhaustion → `evaluation` record + node failure. Interaction with retry/fallback/tools/quota/persistence: recovery rounds re-enter the full route chain (retries and fallbacks apply per round; quota per actual execution; tools within their own loop bound; every round's records persist). **Maximum provider calls per node** = (recovery rounds + 1) × routes × (1 + maxRetries) × (tool iterations + 1) — every factor bounded and enumerated. Deterministic proof: phase12 B1 (scripted simulation — exactly 12 calls across 3 rounds; per-model `[3, 9]`; within the composed bound; ledger `[recovery, recovery, evaluation]`) plus phase7-4 (crash across recovery). No combination of retry × fallback × recovery × tool loop is unbounded or unexpectedly multiplicative.

## 12. Tool semantics

The shipped `createSafeToolRegistry` registers exactly two tools — `math.evaluate`, `text.token_count` — both **pure, deterministic local operations** (no network, no external side effects). Tool execution is bounded: `MAX_TOOL_ITERATIONS = 4` per route (≥ bound → `tool_loop_bound_exceeded` → next route), outputs capped at 2000 chars, unknown/denied tools recorded as errors without failing the node. Tool crash window (N/O): a tool CAN execute again on a re-run within the node's at-least-once window — classified AT-LEAST-ONCE — but because every shipped tool is idempotent-by-construction (pure function), replay is safe; no idempotency claim is made for any future non-pure tool. No tools were added; the surface was not expanded. Locked by phase12 B3 (scripted loop: exactly 5 calls per route, then bound trips).

## 13. Quota semantics

- Provider-reported usage is never fabricated: real providers with UNKNOWN quota are never reconciled with invented numbers (`executor.ts:632`); traces carry `quota: null` when unknown.
- Mock providers consume quota synchronously per executed call (`mockProvider.ts:384`) — retries, fallbacks, recoveries, and tool iterations are each accounted by actual execution, proven by phase12 B2 (per-provider `rpmRemaining = limit − executions`) and phase7-5 (crash side + clean side identical).
- Fallback and recovery calls are independently reconciled (each executed call consumes; successful route synced once into the registry).
- Stream usage: reconciled once on the successful route via the same single call.
- Metadata is not double-applied: rate-limit headers XOR usage consumption (`executor.ts:634-641`).
- Process interruption cannot create impossible quota state: mock consumption is in-memory per process (recreated fresh on restart); registry sync is a single overwrite of provider-reported state; documented limitation — real-provider accounting is provider-enforced and unobservable locally (§20).

## 14. Persistence / torn-write analysis

`atomicStore` (temp + fsync + rename) for state, ledger, memory, manifest; bounded Windows rename retries (above). Corruption detection: syntax-invalid `state.json` → `corrupted_json_file` (never silently valid); audit middle-of-array corruption → `verify()` false, `read()` empties, append fails closed; only a **valid crash tail** (partial final line) is salvaged; a **valid previous state followed by corrupt tail** is detected; ledger `record()` fails closed on corrupted ledger; manifest upgrade blocks on corrupt task state without rewriting sources. Checklist coverage: interrupted write (AC1), truncated file (AC2), malformed JSON (AC1/AC2/AC6), stale temp file (AC1/AC5), swapped records (AC2 reordered), **duplicated records (phase12 C1, new)**, **missing final record = valid crash prefix / mid-file sequence gap = corruption (phase12 C2, new)**, invalid sequence (AC2), valid-previous + corrupt-tail (AC1). All detection is fail-closed, never "interpreted as valid".

## 15. Shutdown semantics

Windows-supported mechanisms only: no SIGKILL injection is used or claimed. Graceful surface: `interruptAfterCompletedNodes` (commits `interrupted`, stops after N nodes); abandoned-run detection via `ACTIVE_TASK_GRACE_MS` + `interruptedTaskScan` (fresh marker = active, stale/absent = interrupted); `cleanStaleTasks` removes only stale `.tmp` files, never active tasks; persistence before every terminal commit is guaranteed by the commit-first ordering; no false "completed" state can arise (every status transition is a single atomic write); no automatic unsafe replay (no auto-resume, §7). Locked by phase6 AC3/AC4/AC5/AC7 and phase7 tests.

## 16. Idempotency decision

No artificial idempotency was implemented; the architecture was assessed first. Classification of every external side effect:

1. inherently read-only — none in the execution path (all provider calls are non-read-only completions);
2. deterministic local operation — the two shipped tools (§12): replay-safe without any mechanism;
3. provider operation with no idempotency guarantee — all five adapters (no idempotency keys in the adapter contract): at-least-once, bounded, documented;
4. tool operation with no idempotency guarantee — none shipped; any future such tool must declare its semantics;
5. operation with genuine provider/tool idempotency support — none exists in the adapter contract; nothing to exploit.

Conclusion: idempotency machinery would add complexity without adding guarantees against a non-transactional provider; explicit bounded at-least-once is preserved and documented instead.

## 17. Tests added

`tests/phase12_execution_semantics.test.ts` — 8 tests, 3 blocks (all labeled deterministic simulation where scripted):

- **A1–A3 (commit-first regression)**: blocked / no-route / node-failure paths — with the first side-store write hung, the authoritative state is already committed and the store is still empty on disk; after release the run completes and the record lands. Fail on the pre-fix ordering.
- **B1** (deterministic bound): retry+fallback+recovery composition — exactly 12 calls, per-model `[3, 9]`, ledger `[recovery, recovery, evaluation]`, within the composed bound.
- **B2** (retry ambiguity): provider really executes then reports NETWORK_ERROR — per-model executions exactly `1 + maxRetries`, each execution consumes one request, node fails with one redacted `execution_failed` record.
- **B3** (tool bound): unregistered tool forces every iteration — exactly 5 calls per route then `tool_loop_bound_exceeded`; registry asserted to contain exactly `[math.evaluate, text.token_count]`.
- **C1–C2** (torn-write checklist edges): duplicated audit sequence numbers are corruption (verify false, append refuses); missing final record is a valid crash prefix while a mid-file gap is corruption (never misclassified as a crash tail).

Also updated: `tests/phase7_crash.test.ts` poll condition to the commit-first contract (it previously asserted the violating order).

## 18. Independent audit

Fresh review as of another developer's work, searching specifically for:

- **Hidden automatic resume** — none: grep over `src/` (`resume`, `autoResume`) matches only comments and read-only status/doctor/ops rendering; CLI has no resume command. ✓
- **Duplicate provider calls** — only via the documented at-least-once windows (K/L/M/O); all bounded. ✓
- **State commits after side effects** — all 9 `saveState` sites re-verified: write-ahead marker (`:146`), commit-first on every terminal path (`:121,:159,:180,:232,:246,:263,:274`), `flushWarnings` re-commit (`:315`). ✓
- **Audit/memory/failure-before-commit paths** — the three violations found and fixed (§5); `mission_started` (`:115`) is an informational start marker, not a completion claim, and precedes the first state write by design (state exists at `:109-114` before it). ✓
- **Double quota reconciliation** — single call site per successful route (`:410`); headers XOR usage; mock sync once. ✓
- **Unbounded retry/recovery/tool loop** — every loop has an explicit bound and a recorded terminal error (B1–B3). ✓
- **Unsafe tool replay** — only pure deterministic tools shipped (B3). ✓
- **Torn-write acceptance** — fail-closed everywhere (C1–C2, phase6 AC suite). ✓
- **Race conditions** — per-task `runOnce` lock (`:88-98`); serialized audit appends with monotonic sequence (phase6 AC8); serialized ledger records; no cross-task shared mutable state in the executor. The pre-lock window (P) can duplicate `execute()` calls — process-level, documented, no state corruption (phase2.8A-25). ✓
- **Stale comments** — executor comments match behavior (Phase 7 comment at `:221-227`; new Phase 12 comments at `:156-159,:176-180,:238-242`). ✓
- **Documentation stronger than implementation** — Phase 7's report claimed the commit-first contract generally; the code held it on the success path only. This report records the discrepancy and its fix; Phase 7 tests were updated; no remaining doc exceeds the implementation. ✓
- **Docs vs. wording rule** — this report and the plan use at-least-once everywhere; exactly-once appears only as "not claimed". ✓

## 19. Final validation

- `npm test` ×2: **817/817 pass, 0 fail** (809 baseline + 8 new; zero regressions), no `.only`, no newly hidden tests, no accidental skips.
- `npm run doctor` exit 0 · `npm run check:secrets` exit 0 (security regression: phase11 suite green, failure records redacted — A3 asserts `[REDACTED]` and no raw key).
- `npm run test:integration` exit 0, 0 tests — **HONEST SKIP** (credentials absent by policy), reported as SKIP, not PASS.
- Workspace after final runs: `.ai-os` only — no debris, no `.tmp`, no running/interrupted test tasks.

## 20. Accepted limitations

- Node/provider/tool work is at-least-once in the documented window (§8); exactly-once is impossible against non-transactional providers (§16).
- Real-provider quota reconciliation is provider-enforced; local accounting only reflects provider-reported state (crash-window exactness unobservable locally) — documented, not invented (§13).
- Crash injection without process termination cannot observe kernel-level states; torn-write behavior is proven at the file level instead (§6).
- Gemini uses the `@google/genai` SDK (not raw fetch) — transport rules apply to the four HTTP adapters; live behavior UNVERIFIED pending Phase 14 (no credentials).
- The pre-lock `execute()` race window (P) can duplicate `execute()` calls at process level; harmless to state (single-flight lock, atomic writes) and documented.

## 21. Remaining technical debt

- Phase 7 documentation overstated commit-first coverage until this phase; corrected here and in the phase7 test — no code debt remains.
- A dedicated resume command (user-visible, explicit) is a deliberate non-feature; if later required, it must re-use `execute()` with persisted state and keep skip-committed semantics.
- Real-provider idempotency keys (if any provider ever adds them) are not modeled in the adapter contract; revisit only with a concrete provider (Phase 14).

## 22. Final verdict

**COMPLETE — VERIFIED.** One material defect found and fixed (commit-first on the three terminal failure paths) with regression tests that fail on the old behavior; every execution window classified, bounded, and tested; delivery semantics documented honestly (at-least-once, no exactly-once claim); no weakened assertions; no new dependencies; no success-path behavior change; security regression clean.
