# Phase 13 — Cross-Process Concurrency: Report

Status: **COMPLETE — VERIFIED** · Date: 2026-08-02 · Baseline: 817/817 · Final: **824/824 pass, 0 fail**

## 1. Objective

Close window P: the per-task execution lock was in-memory only, so two processes sharing a workspace could execute the same task concurrently — duplicate provider calls, last-writer-wins `state.json`, silently lost commits. Extend single-flight across processes with a minimal, stale-safe, Windows-safe file lock; keep the documented at-least-once semantics; prove the lock lifecycle with deterministic tests; re-verify the Phase 7 crash suite against the new surface.

## 2. Baseline

- `npm test` **817/817 pass, 0 fail**, 0 skip (Phase 12 final state).
- `npm run doctor` exit 0 · `npm run check:secrets` exit 0 · `npm run test:integration` exit 0 (5 suites, 0 tests — **HONEST SKIP**, no credentials).
- Workspace: `.ai-os` only.

## 3. Evidence for the window

- The single-flight lock is a per-process `Map` (`executor.ts:93-97`): it serializes `execute()` calls *within* one process only.
- State writes are atomic (temp+fsync+rename, `atomicStore.ts`) — a concurrent writer cannot tear `state.json`, but two live processes each commit their own view: the later commit wins and the earlier run's commits disappear while its provider calls were already made.
- Phase 12 §17 recorded exactly this as the sole unbounded process-level duplicate-execution path ("The pre-lock window (P) can duplicate execute() calls — process-level, documented").

## 4. Design

`TaskLock` (`src/core/taskLock.ts`): one `<taskDir>/.execution.lock` file per task.

- **Acquire** — exclusive `writeFile(..., { flag: "wx" })`; on `EEXIST/EPERM/EACCES`: if the lock is gone, retry; if fresh, throw `TaskBusyError` (`task_busy`); if stale (older than `ACTIVE_TASK_GRACE_MS`, the same 10-minute window `interruptedTaskScan` uses), unlink and retry **once** — a racer that re-created the lock makes the second attempt fail closed.
- **Heartbeat** — the executor touches the lock every `LOCK_HEARTBEAT_MS` (60 s, `unref()`'d interval) so a long provider call never stales its own lock.
- **Release** — `release()` unlinks; `EPERM/EACCES` (Windows/antivirus) retried once after 50 ms, then left for grace. Never throws.
- **Describe** — `{held, stale, ageMs, owner, path}` for tests/doctor.
- **Ownership payload** — `{pid, taskId, startedAt}` (informational; the file's existence is the authority, not its content).

Integration (`executor.ts:92-117`): memory gate → file acquire → heartbeat → `runOnce` → `finally { clearInterval; release }` → memory gate release. In-process second calls still queue on the memory gate (wait, not fail); only cross-process contention fails fast. `FileStateStore.root` made public (`state.ts:9`) so the lock lives on the same root it protects.

## 5. Lock semantics matrix

| Scenario | Behavior |
|---|---|
| Second process, fresh lock held by live run | `task_busy` rejection; zero provider calls; live run untouched |
| Lock older than grace (crash residue) | Overridden once; re-run proceeds with documented at-least-once duplication of the in-flight node |
| Racer recreates the lock during override | Second attempt fails closed (`task_busy`) |
| In-process concurrent `execute()` (same executor) | Unchanged: queued on the memory gate, both complete |
| Lock released before task terminal commit | Impossible by construction: release is in the `finally` of `execute()` |
| Run terminated externally (kill, power loss) | Lock stays; grace makes it stale; re-run overrides — same window as the `inFlight` marker |
| Different tasks in parallel (even two processes) | No contention — lock is per task |
| Re-run of a completed task | Acquire → all nodes skipped → completes; zero provider calls |

## 6. Windows safety

No process signalling anywhere. The only mutating calls are `writeFile` (`"wx"`), `utimes`, `unlink` — all supported on Windows. Antivirus descriptor holds surface as `EPERM/EACCES`: on acquire they fail closed (a lock that cannot be safely overridden stays busy); on release they retry once (50 ms) and then yield to grace. `interruptedTaskScan`/`cleanStaleTasks` are unaffected (the lock is a dotfile inside the task dir; no scan treats it as a task, tmp file, or orphan).

## 7. Delivery semantics unchanged

The lock adds no new delivery promise and removes none: it narrows the *live-contention* window to a single process, but crash recovery keeps the same at-least-once re-execution of the in-flight node after the grace window. Nothing anywhere claims exactly-once.

## 8. Changes made

- `src/core/taskLock.ts` — new: `TaskLock`, `TaskBusyError`, `LOCK_FILE_NAME`, `LOCK_HEARTBEAT_MS`.
- `src/core/state.ts` — `root` made public.
- `src/core/executor.ts` — `TaskLock` field + acquire/heartbeat/release in `execute()`.
- `tests/phase7_crash.test.ts` — 5 abandoned-run sites now backdate the lock (re-run after grace); new `backdateLock` helper.
- `tests/phase13_concurrency.test.ts` — new (7 tests, P1–P6).
- `docs/phase-13-plan.md` — this phase's plan.

## 9. Tests

P1 (second-process `task_busy`, zero provider calls, crash re-run completes exactly the missing node) · P2 (stale override once with fresh owner; fresh rejection; re-acquire after release) · P3 (release on failed and completed paths) · P4 (two processes, different tasks, full parallelism) · P5 (heartbeat defeats a 150 ms grace over 480 ms) · P6 (re-run of a completed task: zero new calls, same committed state, audit verifies).

Phase 7: all 5 crash simulations (mid-provider, F1 success-effects, failure path, recovery, quota) now exercise the real stale-override path — they fail fast (`task_busy`) without the backdate, proving the lock is actually enforced there.

## 10. Independent audit

- **Silent override** — none: acquire throws `task_busy` on any fresh lock; the only override is the bounded stale path (`taskLock.ts` acquire). ✓
- **Override loop** — one retry max per acquire; second failure fails closed; the vanished-file retry is bounded by the racer's own behavior. ✓
- **Heartbeat leaks** — `clearInterval` precedes `release()` in the same `finally`; interval is `unref()`'d, so an abandoned run cannot hold the process open. ✓
- **Release on all paths** — release is in `execute()`'s `finally` (covers completed/failed/blocked/interrupted/empty-plan and thrown errors); `release()` cannot throw. ✓
- **In-memory semantics preserved** — the file lock is acquired *after* the memory gate: same-process concurrency still queues and both calls complete (phase2.8A-25 green). ✓
- **No new unbounded loops** — provider loops unchanged; the only new loop is the bounded acquire. ✓
- **Scan/tooling impact** — zero: no scan matches `.execution.lock`; `clean` removes it with the task dir. ✓
- **Stale comments** — new comments match behavior; phase7 comments updated with the re-run model. ✓
- **Docs ≤ implementation** — every claim in the plan is a verified behavior or an explicit limitation. ✓

## 11. Final validation

- `npm test` ×2: **824/824 pass, 0 fail** (817 baseline + 7 new; zero regressions; no `.only`; no new skips).
- `npm run doctor` exit 0 · `npm run check:secrets` exit 0 · `npm run test:integration` exit 0, 0 tests — **HONEST SKIP** (credentials absent by policy), reported as SKIP, not PASS.
- Workspace after final runs: `.ai-os` only — no debris, no `.tmp`, no stuck locks, no running/interrupted test tasks.

## 12. Accepted limitations

- The stale-override window equals the interrupted-task window (10 min): a genuinely long run whose heartbeat failed for 10+ minutes could be taken over by a re-run — the same ambiguity already documented for the `inFlight` marker; the heartbeat makes it require a fault, not just time.
- The second process is rejected, not queued; callers must retry (the CLI prints the error) — honest fail-fast was chosen over cross-process queueing.
- Antivirus descriptor holds can delay release past the retry; the lock then clears by grace, and the re-run overrides it (documented at-least-once).
- The lock lives on the same filesystem as the workspace; multi-host shared filesystems are out of scope.

## 13. Remaining technical debt

- Doctor does not yet surface lock information (`describe` is ready for it); low value until multi-process runs are routine.
- Cross-process graceful queueing (wait instead of fail) would need a queue file — deliberately not built; fail-fast keeps the semantics honest and bounded.

## 14. Final verdict

**COMPLETE — VERIFIED.** Window P is closed: same-task execution is single-flight across processes with a minimal file lock, stale-safe via the existing grace window, heartbeat-refreshed, released on every terminal path, Windows-safe, and enforced by tests that fail on the pre-fix behavior. Delivery semantics unchanged (at-least-once, never exactly-once); all validation gates green; no weakened assertions; no new dependencies. Continue automatically to Phase 14 (live credentials) and Phase 15 (final gate).
