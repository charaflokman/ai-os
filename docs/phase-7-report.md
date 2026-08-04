# Phase 7 — Execution Reliability & Crash Recovery (Report)

Date: 2026-08-01
Scope: correctness/reliability only — no UI, providers, routing, policy,
cloud, or feature work; CLI commands/exit codes preserved; no auto-resume;
deterministic bounded recovery; Phase 6 conclusions re-verified against code.

---

## 1. Verdict

**COMPLETE WITH ACCEPTED LIMITATIONS.**

The execution lifecycle now has a strict, enforced commit-point contract:
the task state file is committed BEFORE any side store writes, so a crash can
never leave audit/trace/memory ahead of the authoritative state, and a manual
re-run never re-executes a node whose completion is already committed. The
remaining duplicate-work window (crash after provider success, before the
node's state commit) is irreducible without two-phase commit and is exactly
what the write-ahead `inFlight` marker exists to expose. All accepted
limitations are itemized in section 12 and were re-verified against the code.

---

## 2. Baseline (Step 1)

Run 2026-08-01 from a clean workspace (0 task dirs):

- `npm test` — 736/736 pass, 0 fail, 171 suites, ~33.6 s.
- `npm run doctor` — exit 0.
- `npm run check:secrets` — exit 0.
- `npm run test:integration` — 5 suites, SKIP exit 0 (no live credentials;
  honest skip, no fabrication).
- workspace — 0 entries, no `.tmp`, no running/interrupted tasks.

Evidence: `$env:TEMP\p7_baseline.log`, `p7_doctor.log`, `p7_secrets.log`.

---

## 3. Failure windows traced (Step 2)

Full trace in `docs/phase-7-plan.md` §3 (W1-W33). Highlights:

- **W7 — write-ahead marker** (`executor.ts`): persisted before every provider
  call; crash after it leaves `running` + `inFlight{nodeId,startedAt}`; a
  manual re-run skips completed nodes and re-attempts the in-flight node.
- **W15 — effects could run ahead of the state commit** (pre-fix): a crash
  between trace/memory/audit writes and `saveState` left side stores ahead of
  the authoritative state, re-executing external work on restart and leaving
  stale success records. **This was the material finding — fixed (F1).**
- **W16 — the state commit itself**: atomic (temp + fsync + rename, 3x
  EPERM/EACCES/EBUSY retry); a crash mid-write yields old or new state, never
  torn. A persistent write failure is reported loudly (execute rejects), never
  silent.
- **W20 — terminal commit**: crash after the `completed` save only loses the
  `task_completed` audit entry (cosmetic; chain stays verifiable).
- **W21 — multi-process**: no cross-process exclusion; last-writer-wins on
  state; cleanup never removes fresh-marker tasks (even `--all`).
- **W29 — CLI**: `task` creates a fresh taskId every run; interrupted tasks
  are reported by `status` ("تحتاج قراراً — لا استئناف تلقائي") but re-run is
  API-only (documented).
- **W30-W33 — boundedness**: recovery ≤2 attempts/run, retries ≤2 with capped
  backoff (5 s) and Retry-After ≤30 s, tool loop ≤4, in-flight marker is
  node-level (attempt field informational).

---

## 4. Recovery model (Step 3)

R1-R9 in `docs/phase-7-plan.md` §4. Core semantics:

1. **No auto-resume, ever.** Nothing re-enters a task on its own; only an
   explicit API re-run (`executor.execute(mission, plan)` with the same
   taskId) continues it. Verified by grep: no resume code exists.
2. **State file = single authoritative commit point.** Side stores never gate
   the outcome; failures degrade to durable warnings.
3. **Within a process, a node executes exactly once.** Retries/fallback/
   recovery are internal, capped loops.
4. **Across a crash, external work is at-least-once** — only for the node
   whose provider succeeded and whose commit was lost; the marker exposes the
   window, it never auto-fills it.
5. **Bounded, deterministic recovery** with no random decisions.
6. **Crash classification**: fresh marker (≤10 min) = active/hung; stale or
   absent = interrupted (needs a decision).
7. **Storage failures**: corruption fails closed (never overwrite/fabricate);
   effect failures fail open (warnings); state writes atomic.

---

## 5. Implementation (Step 4)

Two changes, both minimal and backward-compatible:

1. **F1 — commit-before-effects (material).** `src/core/executor.ts`: the
   node-success path now saves the completed state BEFORE the trace/memory/
   audit effects; a new `flushWarnings(state, before)` re-saves when effects
   pushed warnings, preserving the Phase 6 durable-warning contract. Applied
   to every post-commit effect batch: success path, empty-plan, blocked,
   no-route, interrupt, and completed terminals. Invariant now holds: **side
   stores never run ahead of the state**. Narrowing the duplicate-work window
   to a single atomic save.
2. **F2 — constant reuse (cosmetic).** `src/cli/index.ts` imports
   `ACTIVE_TASK_GRACE_MS` instead of a duplicated `10 * 60 * 1000`.

All other findings (F3-F10) are documented (plan §3.6) with no code change:
marker attempt field semantics, approval pre-call persistence, no provider
watchdog, no CLI resume command, recovery-counter reset across cycles, tool
loop quota bookkeeping, orphaned side-store files after `clean`, legacy test
pollution of the default workspace.

---

## 6. Crash regression tests (Step 5)

`tests/phase7_crash.test.ts` — 6 tests, deterministic in-process crash
simulation (side effect + never-return/never-commit, then a FRESH system
instance re-runs the task from the persisted workspace; no process killing):

1. **Crash mid-provider** — completed nodes never re-executed (shared
   external-work counter: n1 = 1 across both runs); in-flight node runs
   exactly once more (n2 = 2); audit chain verifiable; final state clean.
2. **Crash during side effects (after commit)** — F1 regression: restart
   skips the committed node even though its trace was never written (n1 = 1);
   the interrupted scan classifies the crash signature (running + no marker).
3. **Crash in the failure path** — failure records survive the crash,
   redacted (`[REDACTED]`, raw key absent); restart recovers the node.
4. **Crash during evaluation recovery** — restart re-attempts boundedly
   (exactly 4 provider calls total), ledger accumulates (3 records), no
   infinite loop.
5. **Quota consistency** — exactly one request consumed per executed call per
   process (exact rpm assertions), no double-counting from the crash.
6. **Multiple broken side stores** — 10 warnings (6 audit + 2 memory +
   2 trace) all durable via the flush save; task still commits.

Plus Phase 6 suites re-run green in every full run: AC2 crash-tail salvage,
AC3 write-ahead marker, AC4 interrupted-vs-active, AC5 clean safety, AC7
restart reload, AC8 serialized appends.

---

## 7. Idempotency / duplicate-execution analysis

- **Within a process**: exactly-once per node (single execution; retries and
  fallback are internal to one provider call).
- **Across a crash**: at-least-once with a precisely bounded window — only
  `provider success → node state commit`. After the commit, a re-run is a
  no-op for that node (test 2). Before the commit, the node re-executes once
  on an explicit re-run (test 1). Everything else (failed attempts, retries,
  recovery, evaluation) duplicates at most failed work at bounded cost.
- **Never silent**: the write-ahead marker exists on disk during the entire
  window; `status`/doctor surface interrupted tasks; nothing re-runs without a
  user action.
- **Tools**: the safe registry is read-only and local (`math_evaluate`,
  `text_token_count`) — no external tool side effects to duplicate.
- **Quota**: consumption matches executed calls exactly (test 5); a crashed
  call never consumed, a re-run consumes once.

---

## 8. Persistence consistency

- Atomic writes everywhere on the state path (temp + fsync + rename, retried
  on Windows EPERM/EACCES/EBUSY); crash yields old-or-new, never torn
  (Phase 6 AC1, re-verified).
- Commit-first ordering guarantees the on-disk state always reflects executed
  work: a node in `completedNodeIds` was executed; effects for it may lag (a
  crash can drop trace/memory/audit entries for a committed node — an honest
  gap, chain stays verifiable), but never precede.
- Failure records (ledger) persist independently and survive the crash
  (test 3) — including the record for the very node whose state commit was
  lost.
- CLI-verified against a synthetic crashed workspace: `status` flags the
  interrupted task, doctor's Task-state check FAILs (exit 1), `clean
  --dry-run --all` lists it, `clean --all` removes it, doctor returns OK.

---

## 9. Security verification

- `npm run doctor` — exit 0 (workspace clean; reliability layer wired; no
  secrets; no live credentials required).
- `npm run check:secrets` (`doctor --strict`) — exit 0.
- `npm run test:integration` — SKIP exit 0 (no live keys; honest skip).
- Crash-suite evidence: the simulated crash error carried a real-looking
  `sk-...` key; the failure ledger stored `[REDACTED]` only, and no raw
  secret reached disk (test 3 assertion).

---

## 10. Regression results

- `p7_smoke.log` (after F1+F2): 736/736, 0 fail.
- `p7_full1.log` (after crash suite + flush extension): **742/742, 0 fail**,
  177 suites, ~33.7 s.
- `p7_crash_test.log` standalone: 6/6 pass.
- All existing suites untouched green — including the Phase 6 durable-warning
  contract test (567-580) and the audit sequence tests.

---

## 11. Independent audit findings (Step 8)

Each item verified by code reading + a concrete passing test:

1. Duplicate provider calls → prevented for committed nodes (test 1, 2).
2. Lost state → impossible: every path persists; commit-first ordering
   (tests 2, 3).
3. False success → impossible: completed requires every node committed after a
   validated provider success; degraded stores surface as warnings (test 6).
4. Infinite recovery → impossible: bounded per run and per crash cycle
   (test 4, `MAX_RECOVERY_ATTEMPTS=2`).
5. Retry amplification → bounded: maxRetries=2, capped backoff, Retry-After
   cap 30 s, finite fallback chain; counters reset per process run.
6. Quota double counting → none beyond executed calls (test 5).
7. Audit corruption → fail-closed append, `verify()` green across crashes
   (tests 1, 2; Phase 6 AC2).
8. Unsafe auto-resume → none exists (grep over `src/` — only comments).
9. Races → per-task serialization in audit/memory/ledger; per-process execute
   lock; multi-process last-writer-wins documented (W21).
10. New F1 interaction: a flush-save failure after a committed node is
    recoverable — the node stays committed and a re-run skips it (strictly
    better than the pre-F1 behavior, which re-executed the node).

---

## 12. Accepted limitations

1. **At-least-once external work in one window**: crash between provider
   success and the node's state commit may re-execute that node's provider
   call on a manual re-run. Irreducible without two-phase commit; exposed by
   the write-ahead marker; no auto-resume.
2. **No CLI resume command** — interrupted tasks are reported by `status` but
   re-run is API-only (`executor.execute` with the same taskId).
3. **No provider-call watchdog** — a hung provider keeps the marker fresh for
   10 minutes before the task reads as interrupted; legitimate long streams
   are not killed.
4. **Recovery/retry counters reset across crash cycles** — bounded per process
   run; each cycle is human-initiated, so cycles are bounded by humans.
5. **Multi-process, same task** — no cross-process exclusion; last-writer-wins
   on state; cleanup protects fresh-marker tasks.
6. **Committed-node side effects may be lost** — a crash during effects can
   drop trace/memory/node_completed entries for an already-committed node
   (audit chain stays verifiable; state remains authoritative).
7. **Quota/accounts not persisted** (Phase 6) — a restart rebuilds providers
   with full mock quotas; consumption is exact per process (test 5).
8. **`clean` leaves orphaned root-level side-store files** (`*.audit.jsonl`,
   `*.memory.json`, `*.failures.json`) — pre-existing hygiene gap (F9);
   phase close wipes the workspace dir.
9. **Legacy test suites pollute `CWD/workspace`** (~97 default-root call
   sites) — pre-existing, non-interfering (F10); workspace wiped at close.
10. **No folder-level fsync** for directory entries (Windows); file writes are
    fsync'd atomically (Phase 6).
11. **`inFlight.attempt` is informational** — always persisted as 0; the
    marker is node-level.

---

## 13. Final validation (Step 9)

- `npm test` full suite — **742/742, 0 fail** (second consecutive full green
  run after the final fixes; first: `p7_full1.log`).
- `npm run doctor` — exit 0.
- `npm run check:secrets` — exit 0.
- `npm run test:integration` — 5 suites SKIP, exit 0.
- Workspace: wiped to **0 entries** (phase-close procedure; the debris was
  test-generated and gitignored), no `.tmp`, no running/interrupted tasks;
  doctor re-run OK afterwards.

---

## 14. Final classification

**COMPLETE WITH ACCEPTED LIMITATIONS.**

Phase 7 delivered: the failure-window trace (33 windows), the recovery
semantics (R1-R9), the commit-first fix with durable warning flushes, the
constant consolidation, a 6-test deterministic crash regression suite, an
independent audit with 10 verified items, and full re-validation (742/742
twice, doctor, secrets, integration, clean workspace). Every accepted
limitation is explicitly listed above with its code location and rationale;
none of them silently duplicate external work, and none bypass the
"recovery is a deliberate, user-visible decision" contract.
