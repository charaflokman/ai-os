# Phase 7 — Execution Reliability & Crash Recovery (Plan)

Status: **completed — COMPLETE WITH ACCEPTED LIMITATIONS** (steps 1-10 done).
Last updated: 2026-08-01

---

## 1. Scope and constraints

Phase 7 hardens what happens when the process dies mid-execution. It is a
correctness/reliability pass ONLY:

- No UI redesign, no new providers, no routing changes, no policy changes.
- No cloud / server / daemon work; the system remains a CLI + library.
- No feature creep, no architecture rewrites.
- CLI commands, exit codes, and backward compatibility are preserved.
- External provider work is **never repeated silently** within a process; a
  crash may cause an explicit manual re-run to repeat work (at-least-once,
  documented), but nothing re-executes on its own.
- No auto-resume of crashed tasks. Recovery is a deliberate, user-visible
  decision; the code never re-enters a task by itself.
- All recovery behavior is deterministic and bounded (fixed retry/recovery
  caps, no randomness in decisions).
- Phase 6 conclusions are re-verified here, not blindly trusted (e.g., the
  accepted-limitations list is checked against the actual code again).

---

## 2. Step 1 — Baseline (evidence)

Run on 2026-08-01 from a clean workspace (0 task dirs):

| Check | Result |
|---|---|
| `npm test` (full suite, `node --test tests/*.test.ts`) | PASS — 736 tests, 0 fail, 0 cancelled, duration ~33.6s |
| `npm run doctor` | exit 0 |
| `npm run check:secrets` (`doctor --strict`) | exit 0 |
| `npm run test:integration` (live providers) | SKIP exit 0 (no live credentials — honest skip) |
| workspace | 0 entries, no `.tmp`, no running/interrupted tasks |

Evidence logs: `$env:TEMP\p7_baseline.log`, `p7_doctor.log`, `p7_secrets.log`.

---

## 3. Step 2 — Failure-window trace (every boundary)

Trace of the full lifecycle through `WorkflowExecutor.runOnce`
(`src/core/executor.ts:101-249`). Crash = process termination at any await;
"restart" = any later explicit re-run (API: `executor.execute(mission, plan)`
with the same taskId — the CLI `task` command always creates a fresh taskId,
so the CLI cannot resume; see W29).

### 3.1 Pre-execution persistence (task creation)

| ID | Boundary | Location | Crash impact | Restart behavior | Duplicate external work |
|---|---|---|---|---|---|
| W1 | Intake → mission in memory | `master.ts:24` | Nothing persisted. | Nothing to resume. | No |
| W2 | `saveMission` | `executor.ts:102` | Atomic write: old file or new, never torn; orphan `.tmp` cleaned by `clean` after 1h. Write failure (EPERM exhausted) → `execute` rejects → CLI prints error, exit 1. | Re-run from scratch. | No |
| W3 | `savePlan` | `executor.ts:103` | Same as W2. Dir may exist with `mission.json` only. | Re-run rewrites plan. | No |
| W4 | State load | `executor.ts:105-107` | Corrupt `state.json` → `corrupted_json_file` → `execute` rejects (never silently overwritten). | Deterministic error; `status <id>` and doctor report it. | No |

### 3.2 Task run — per node

| ID | Boundary | Location | Crash impact | Restart behavior | Duplicate external work |
|---|---|---|---|---|---|
| W5 | `mission_started` audit | `executor.ts:111` | Effect-wrapped; loss is cosmetic (no audit entry). | N/A. | No |
| W6 | Empty-plan terminal | `executor.ts:113-120` | Crash before `saveState` → nothing persisted. | Re-run repeats (no provider). | No |
| W7 | **Write-ahead `inFlight` marker save** | `executor.ts:138-140` | The central boundary. Crash any time after this save and before the terminal commit leaves disk = `running` + `inFlight{nodeId,startedAt,attempt:0}` + `currentNodeId`. | `interruptedTaskScan` flags it as interrupted (stale marker after 10 min). Manual re-run continues: completed nodes skipped, current node **re-executed**. | **Yes — at-least-once for the in-flight node** (unavoidable without 2PC; no auto-resume). |
| W8 | `node_started` audit | `executor.ts:141` | Effect-wrapped; cosmetic. | N/A. | No |
| W9 | Approval gate | `executor.ts:143-156` | `state.approvals.push` happens in memory; approved path has **no save before the provider call** — crash loses the approval record. | Approval re-requested; no external work duplicated. | No (minor: approval not durable pre-call) |
| W10 | Provider call (execute / stream / tool loop) | `executor.ts:175-184`, `445-506` | Crash mid-call = W7. A **hung provider** (never resolves) leaves a fresh marker for 10 min, then reports interrupted-stale. No watchdog timeout (accepted: real streams can be long). | Re-run re-attempts from the node start. | Yes (same class as W7) |
| W11 | Retry `sleep` between attempts | `executor.ts:521-533` | Crash during sleep = W7. Retry counter is in-memory only. | Retries reset (attempt not persisted). Bounded (maxRetries=2). | At worst duplicates attempts |
| W12 | Route fallback chain | `executor.ts:283-379` | Crash mid-fallback = W7. | Re-run starts from primary route again. | At worst duplicates failed attempts |
| W13 | Tool execution | `executor.ts:498` | Safe registry is read-only local (`math_evaluate`, `text_token_count` — no external I/O). Crash mid-tool = W7. | Re-run. | No external side effects exist |
| W14 | Quota reconciliation | `executor.ts:363`, `565-590` | Crash between provider success and `reconcileQuota` → local quota **not decremented** (under-count; provider server still enforces real limits). Recovery of the catch swallows bookkeeping errors. | Re-run decrements quota for the re-run. At-least-once consumption matches at-least-once execution. | Consistent by construction |
| W15 | **Effects (trace / memory / node_completed audit)** | `executor.ts:208-210` | Side stores can run **ahead of** the state commit: crash mid-effects leaves trace/audit showing success while state still says `running`+marker. Stale success records survive a restart re-run. Violates the invariant "side stores never ahead of the authoritative state". | Re-run re-executes the node (state is authoritative) → duplicate work + duplicate audit/trace entries. | **Yes — F1 finding** |
| W16 | **State commit after node success** | `executor.ts:211` | The commit point. Crash mid-write = atomic (old `running` or new `completed`). If the save itself fails persistently (EPERM exhausted / disk full) → catch path (213) → `failed` + effects + second `saveState` → throws → `execute` rejects, disk left `running`+marker (stale). Honestly reported, wedged-looking. | Old state → node re-executes (at-least-once). New state → node skipped. | Yes only for the old-state branch |
| W17 | Evaluation / recovery loop | `executor.ts:185-201` | Verdict not persisted; recovery attempt counter is in-memory. `recordFailure` (ledger) persists per attempt. Crash mid-recovery → ledger has the recovery record, loop position lost. | Re-run restarts recoveries from attempt 1 (escalation repeats). Bounded per process run; each cycle is human-initiated, so cycles are bounded by humans. | No (recovery re-attempts only) |
| W18 | Failure path (node failed) | `executor.ts:213-227` | Crash before final `saveState` → disk stays `running`+marker. | Re-run re-attempts the node (provider already failed; cost-only). | No successful work duplicated |
| W19 | Interrupt boundary | `executor.ts:229-236` | Crash between node commit (211) and interrupt save → disk = `running` + node in `completedNodeIds` + no marker → re-run **skips** the completed node and continues. Correct resume. | Crash between interrupt save and audit → audit lost, state `interrupted`. | No |
| W20 | Terminal `completed` | `executor.ts:239-248` | Crash between `saveState` (242) and `task_completed` audit (243) → state completed, audit entry missing (cosmetic; `verify()` stays green). Report is derived in memory only — regenerable from state. | None needed. | No |

### 3.3 Cross-cutting / stores

| ID | Boundary | Location | Crash impact | Restart behavior | Duplicate external work |
|---|---|---|---|---|---|
| W21 | Multi-process same task | `executor.ts:49,87-99` | Per-process lock map only — no cross-process exclusion. Two processes on one task both execute external work; last-writer-wins on `state.json`. | Accepted limitation (Phase 6, re-verified). `clean` never removes fresh-marker tasks (workspace.ts:197-202). | Yes (concurrency, documented) |
| W22 | Atomic store | `atomicStore.ts` | Temp + fsync + rename; crash → old or new, never torn. `renameWithRetry` (3 attempts, 50-150ms backoff) absorbs Windows EPERM/EACCES/EBUSY. Orphan `.tmp` removed after 1h. | Clean. | No |
| W23 | Audit trail | `audit.ts` | Crash tail (unterminated final line) salvaged; mid-file corruption → fail closed (append refuses, `verify()` false). | Deterministic. | No |
| W24 | Failure ledger / session memory | `failureRecord.ts`, `sessionMemory.ts` | Fail closed on syntax corruption; atomic writes. | Deterministic. | No |
| W25 | Corrupt `state.json` | `state.ts:62-71` | `loadState` throws `corrupted_json_file`; never overwritten silently. | `execute` rejects; `status`/doctor report. | No |

### 3.4 Observability / CLI

| ID | Boundary | Location | Crash impact | Restart behavior | Duplicate external work |
|---|---|---|---|---|---|
| W26 | `status` freshness window | `cli/index.ts:157` | Hardcoded `10 * 60 * 1000` duplicates `ACTIVE_TASK_GRACE_MS` (workspace.ts:23). | Drift risk if one changes. **F2 finding** (cosmetic). | N/A |
| W27 | Interrupted scan vs. clean | `workspace.ts:110-145,185-230` | Consistent 10-min grace; clean retains fresh-marker tasks even with `--all`. | Correct. | No |
| W28 | Effect-failure warnings | `executor.ts:257-270` | Warnings pushed in memory; persisted at the NEXT `saveState`. Crash before that save loses the warning (cosmetic — warnings imply storage is already degrading). If F1 lands, warnings need an explicit flush save. | N/A. | No |
| W29 | CLI resume path | `cli/index.ts:107-134` | Intake creates a random taskId per run — the CLI **cannot** re-run a crashed task; only the API can (same mission/plan objects). `status` reports interrupted tasks as "need a decision" but offers no resume command. | **F6 finding** (operational gap — document; adding a CLI resume flag is out of scope: no feature creep). | N/A |

### 3.5 Determinism / boundedness

| ID | Boundary | Location | Impact | Verdict |
|---|---|---|---|---|
| W30 | Recovery attempts | `failureRecord.ts:35` | `MAX_RECOVERY_ATTEMPTS=2`, deterministic escalation via `recoveryBudget`. Bounded per process run; across crash cycles each cycle resets the counter (human-initiated, so bounded in practice). | OK, documented |
| W31 | Retry policy | `retry.ts:31-39,41-53` | maxRetries=2, backoff capped 5s, Retry-After capped 30s, jitter ≤250ms. Deterministic bounds. | OK |
| W32 | `inFlight.attempt` | `executor.ts:139` | Always persisted as `0`; never updated during recovery iterations — the marker is node-level and the field is dead weight. Either use it or document. | **F3 finding** (document) |
| W33 | Tool loop bound | `executor.ts:32,454` | `MAX_TOOL_ITERATIONS=4`. | OK |

### 3.6 Findings (Step 4 decisions)

| ID | Severity | Finding | Proposed action |
|---|---|---|---|
| **F1** | Material | Effects (trace/memory/audit) run **before** the state commit (executor.ts:208-210). A crash in that window leaves side stores ahead of the authoritative state and duplicates external work on re-run, plus stale success records. | **Fix**: commit state (mark node completed, clear marker) **before** effects; run effects after; if `state.warnings` grew during effects, save again (flush warnings). Preserves Phase 6 "effects never block the outcome" and the durable-warning contract (phase6_persistence.test.ts:567-580). Narrows the duplicate-work window to a single atomic save and enforces the invariant "side stores never ahead of state". |
| F2 | Cosmetic | `cli/index.ts:157` hardcodes the 10-min grace instead of importing `ACTIVE_TASK_GRACE_MS`. | Fix (1-line import). |
| F3 | Cosmetic | `inFlight.attempt` always persisted as 0. | Document as node-level marker semantics (no behavior change). |
| F4 | Minor | Approved-path approval record not saved before the provider call. | Document (no external work duplicated; re-approval on restart). |
| F5 | Minor | No watchdog timeout for hung providers (10-min stale detection only). | Document as accepted limitation (legitimately long streams). |
| F6 | Minor | No CLI resume path for interrupted tasks (API-only re-run). | Document (no feature creep). |
| F7 | Minor | Recovery attempt counter resets across crash cycles. | Document (bounded per run, human-bounded cycles). |
| F8 | Minor | Tool-loop intermediate provider calls are not quota-reconciled (pre-existing, non-crash). | Out of scope — document only. |
| F9 | Minor | `clean` removes task dirs but NOT orphaned root-level side-store files (`*.audit.jsonl`, `*.memory.json`, `*.failures.json`) whose task dir is gone (they live at the workspace root, keyed by taskId). Pre-existing Phase R/6 hygiene gap; doctor counts dirs only, so this is invisible. | Document as accepted limitation; phase close removes the whole (gitignored) workspace dir. |
| F10 | Minor | Legacy test suites (~97 call sites) build systems with the DEFAULT root, polluting `CWD/workspace` on every full run. Pre-existing; tests pass and are isolated otherwise. | Document; final phase-close procedure wipes the workspace dir (as in Phase 6). |

### F1 amendment (after implementation)

The flush save was extended beyond the success path: every terminal site that
runs effects AFTER its final state commit (empty-plan, blocked, no-route,
interrupt, completed) now calls `flushWarnings` so post-commit warnings stay
durable. Verified by the new crash suite (10 warnings = 6 audit + 2 memory +
2 trace, all on disk). A flush-save failure after a committed node is
recoverable: the node stays committed, the run reports the storage error, and
a re-run skips the node (strictly better than pre-F1, where the same storage
failure re-executed the node).

---

## 4. Step 3 — Recovery semantics (draft, pending review)

R1 — **No auto-resume.** Nothing re-executes a running/interrupted task on its
own. Only an explicit API re-run (`executor.execute(mission, plan)` with the
same taskId) continues a task. The CLI creates new tasks only.

R2 — **State file is the single authoritative commit point.** Audit, trace,
memory, failure ledger, and quota registry never gate the outcome; a failing
side store degrades to a durable warning on the state.

R3 — **Within a process, a node executes exactly once.** Retries/fallback/
recovery are same-call-set internal loops with fixed caps; no silent re-entry.

R4 — **Across a crash, external work is at-least-once.** A crash between
provider success and the node's state commit may repeat that node's work on an
explicit re-run. This is the accepted price of crash atomicity without 2PC and
is why the write-ahead marker exists: the marker identifies the window, it
does not auto-fill it.

R5 — **Bounded, deterministic recovery.** Recovery ≤2 attempts per process run
with deterministic budget escalation; retries ≤2 with capped backoff and
Retry-After ≤30s; tool loop ≤4 iterations.

R6 — **Terminal states are terminal within a run**: `completed`, `failed`,
`blocked`, `interrupted`. A manual re-run may re-attempt nodes of any state
except those already in `completedNodeIds`.

R7 — **Crash classification** (status `running`): fresh inFlight marker
(≤10 min) = active/executing now (or hung); stale or absent marker =
interrupted, needs a decision. Cleanup never removes fresh-marker tasks, even
with `--all`.

R8 — **Storage failures**: corruption fails closed (never overwrite, never
fabricate); effect failures fail open (warnings); all state writes atomic.

R9 — **Multi-process**: no cross-process exclusion; last-writer-wins on state;
documented. Cleanup protects active tasks.

---

## 5. Steps 4-10 (record)

- Step 4 (implementation): F1 + F2 landed.
  - `src/core/executor.ts` — success path now commits the node completion to
    state BEFORE the trace/memory/audit effects; added `flushWarnings` and
    applied it to every post-commit effect batch (success, empty-plan, blocked,
    no-route, interrupt, completed). Side stores can never run ahead of the
    authoritative state; post-commit warnings stay durable.
  - `src/cli/index.ts` — imports `ACTIVE_TASK_GRACE_MS` instead of a hardcoded
    10-minute constant.
- Step 5 (crash tests): `tests/phase7_crash.test.ts` — 6 tests (see matrix
  below; T1/T5/T9/T10/T12/T13/T15 covered by existing Phase 6/7 suites, noted
  in the report).
- Step 6 (persistence-consistency): verified via the CLI against a synthetic
  crashed workspace (status flags interrupted task; doctor Task-state check
  fails with exit 1; `clean --dry-run --all` lists it; `clean --all` removes
  it; doctor returns to OK). Evidence: `p7_doctor2.log`, CLI run above.
- Step 7 (security): `npm run doctor` exit 0, `npm run check:secrets` exit 0,
  `npm run test:integration` honest SKIP exit 0.
- Step 8 (independent audit): see report section 8 (every item verified by
  code reading + a concrete passing test).
- Step 9 (final validation): full suite green twice after final fixes
  (742/742 both), doctor/secrets/integration green, workspace wiped to 0
  entries as the phase-close procedure.
- Step 10 (docs): this file + `docs/phase-7-report.md` (14 sections). README
  unchanged — no user-facing behavior changed (commit ordering and warning
  durability are internal invariants; CLI commands, exit codes and outputs
  unchanged).

### Step 5 crash matrix (actual tests)

1. Crash mid-provider — completed nodes never re-executed; in-flight node
   re-executes exactly once (at-least-once, asserted via a shared external-work
   counter). PASS.
2. Crash during side effects (after the state commit) — restart skips the
   committed node; side stores never ahead of state (F1 regression). PASS.
3. Crash in the failure path — failure records survive (redacted: `[REDACTED]`,
   raw key never persisted); restart recovers the node. PASS.
4. Crash during evaluation recovery — restart re-attempts boundedly (exactly
   4 calls total), ledger accumulates (3 records), no infinite loop. PASS.
5. Quota consistency — exactly one request consumed per executed call per
   process; no double-counting from the crash (rpm-remaining exact). PASS.
6. Multiple broken side stores (audit+memory+trace) — all warnings durable via
   the flush save; state remains the commit point. PASS.
7. (Existing Phase 6 suites) AC2 crash-tail salvage, AC3 marker semantics,
   AC4 interrupted-vs-active, AC5 clean safety, AC7 restart reload, AC8
   serialized appends. All green in every full run.
