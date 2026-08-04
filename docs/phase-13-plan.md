# Phase 13 — Cross-Process Concurrency: Plan

Status: **COMPLETE — VERIFIED** · Date: 2026-08-02 · Baseline: 817/817 · Final: **824/824 pass, 0 fail**

## Goal

Close window **P** — the last open execution race documented in Phase 12 (§17, §20): the per-task single-flight lock is **in-memory only** (`executor.ts`), so two *processes* sharing a workspace can execute the same task concurrently. Both would run provider calls and write `state.json` last-writer-wins: atomic writes prevent torn state, but one process's commits are silently lost and external work is duplicated. This phase extends single-flight across processes with a minimal, stale-safe, Windows-safe file lock, without changing the documented at-least-once delivery semantics.

## Provenance

`docs/roadmap.md` defines only Phases 0–5. Phase 13 (like Phases 6–12) is derived from repository debt: Phase 12's independent audit identified window P as the only remaining unbounded process-level duplicate-execution path and listed it under "Remaining technical debt" — this phase closes it.

## Design

### TaskLock (`src/core/taskLock.ts`)

| Aspect | Decision | Rationale |
|---|---|---|
| Primitive | One lock file per task: `<taskDir>/.execution.lock`, created with exclusive `"wx"` create | Create-or-fail is atomic on every supported filesystem, including Windows |
| Second process | Fails fast: `TaskBusyError` (code `task_busy`) while a fresh lock is held | A live run is never silently overridden; the caller can retry later or surface the conflict |
| Staleness | A lock older than `ACTIVE_TASK_GRACE_MS` (10 min — the same "active task" window `interruptedTaskScan` uses for the write-ahead `inFlight` marker) is crash residue and is overridden exactly once | Consistent semantics: what the scan already calls "interrupted" is also what a re-run may take over |
| Race on override | One override attempt; if a racer re-created the lock, fail closed (`task_busy`) | Never loop or silently steal twice |
| Heartbeat | Executor refreshes the lock with `utimes` every `LOCK_HEARTBEAT_MS` (60 s, `unref()`'d) | A long provider call must never make its *own* lock look stale |
| Release | `release()` unlinks on every terminal path (completed / failed / interrupted / blocked / empty plan); EPERM/EACCES retried once then left to grace | Windows/antivirus descriptor holds must not block termination |
| Windows-safe | No process signalling; only `writeFile(wx)`, `stat`, `utimes`, `unlink` | All supported on Windows; no POSIX-only calls |
| Diagnostics | `describe(taskId)` → `{held, stale, ageMs, owner, path}` | Test and future doctor surface |

### Integration

`WorkflowExecutor.execute()` (`executor.ts:92-117`): after the in-memory gate serializes same-process calls, the file lock acquires (cross-process gate); the heartbeat starts; `runOnce` runs; the `finally` clears the heartbeat and releases the lock before the memory gate opens. In-process concurrency is unchanged (queued on the memory gate), so the second *in-process* call waits instead of failing — only a second *process* fails fast. `TaskLock` derives its root from `FileStateStore.root` (now public, `state.ts:9`) — the lock lives on the same workspace as the state it protects.

### Crash semantics (unchanged)

The lock does not change delivery: a crash leaves a fresh lock held by the dead run; a manual re-run after the grace window overrides it as stale — the same at-least-once window already documented for the `inFlight` marker. Phase 7's crash tests now model that re-run by backdating the lock (the stale-override code path) before the second system executes.

## Tests

`tests/phase13_concurrency.test.ts` (7 tests, P1–P6):

- **P1** — a second *process* (fresh system, same root) executing the same task is rejected with `task_busy`, makes zero provider calls; after the crash the backdated lock is overridden and the re-run completes exactly the missing node.
- **P2** — stale lock (grace expired) is overridden once with a fresh owner; fresh lock rejects; release enables re-acquire.
- **P3** — the lock is released on failed and completed terminal paths.
- **P4** — parallel different-task execution across two processes: the second completes while the first is gated.
- **P5** — the heartbeat defeats the grace window: a touched lock stays fresh and is never overridden.
- **P6** — re-running a completed task is stable: zero new provider calls, committed state unchanged, audit still verifies.

Updated `tests/phase7_crash.test.ts`: each of the 5 abandoned-run (crash) tests backdates the lock before the fresh-system re-run, modeling the post-grace re-run — they now exercise the real stale-override path instead of hitting `task_busy`.

## Exit gate

- `npm test` twice: all pass, zero regressions, no `.only`, no hidden skips.
- `npm run doctor` exit 0 · `npm run check:secrets` exit 0 · `npm run test:integration` exit 0 (honest skip — no live credentials).
- Workspace after final runs: `.ai-os` only.
- Independent audit: no silent override path, heartbeat cleared on every path, release on every terminal path, no new unbounded loops, no stale comments, docs never exceed the implementation.
- Report written; continue automatically to Phase 14 (live credentials) and Phase 15 (final gate).
