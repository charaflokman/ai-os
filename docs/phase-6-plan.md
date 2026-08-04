# PHASE 6 PLAN — DURABLE STATE & PERSISTENCE

## Mission

Make important AI OS state durable, recoverable, integrity-verifiable, and safe across process restart and failure — with the smallest correct change to the existing file-based architecture. No SQLite, no new dependencies, no UI, no cloud, no server, no routing/provider redesign.

## Evidence: current persistence architecture (post-Phase-5)

| State | Store | Format | Atomic write | Survives restart | Corruption handling today |
|---|---|---|---|---|---|
| mission/plan/state | `FileStateStore` (`src/core/state.ts`) | JSON per task dir | tmp+rename (no fsync) | Yes | honest `corrupted_json_file` error |
| traces | `LocalTraceStore` | JSONL append per task dir | append | Yes | read throws (CLI handles) |
| audit | `AuditTrail` (`src/core/audit.ts`) | JSONL append at root | append | Yes | **read() → [] on ANY parse error → verify() returns TRUE (tampered trail passes)** |
| memory | `SessionMemory` | JSON rewrite at root | **NO — direct writeFile (torn write → silent data loss)** | Yes | read() → [] (corrupted → looks empty) |
| failures | `FailureLedger` | JSON rewrite at root | **NO — direct writeFile** | Yes | read() → [] |
| quota | in-memory (`QuotaManager` + registry) | — | — | No (by design) | UNKNOWN stays UNKNOWN — correct |
| account enable/disable | in-memory registry | — | — | No (no CLI surface; provider defaults + policy are authority) | — |

## Identified persistence failures (P1–P6)

- **P1 — Torn writes corrupt memory/failures and are then silently presented as empty** (direct `writeFile` in `sessionMemory.ts:78`, `failureRecord.ts:50`). Violates "never silently convert corrupted state into valid-looking state".
- **P2 — Audit false-success on corruption**: `audit.ts:read()` collapses to `[]` on one bad line → `verify()` (which reads through the same path) returns true. Middle-line tampering makes the whole trail invisible AND verified. Only a partial trailing line (crash tail) may be salvaged; anything else must FAIL verification. `append()` must fail closed rather than extend a tampered chain.
- **P3 — No write-ahead intent: crash after provider call → duplicate external work.** Completion is persisted AFTER the provider call (`executor.ts:197`). A crash in between leaves the node absent from `completedNodeIds`; restart re-runs it → duplicate provider call with no idempotency strategy.
- **P4 — Interrupted tasks are unidentifiable from any surface**: crashed tasks stay `status:"running"` forever; doctor and `status` do not report them.
- **P5 — `clean` can delete a task dir while the task is executing in another process** (no guard in `cleanStaleTasks`).
- **P6 — No versioning/migration infrastructure and no orphan-tmp cleanup** (crashed `writeJson` leaves `*.tmp` files counted as workspace bytes).

## Architecture selected

**Stay file-based. No SQLite.** Justification: data is per-task JSON/JSONL with no cross-record transactional invariants; the real gaps are single-file write atomicity, audit integrity semantics, write-ahead intent, identification surfaces, and versioning — all fixable with ~zero dependencies. `node:sqlite` (experimental in Node 24) would add a new failure surface, a migration of every record, and no benefit for the actual invariants. Single-user local CLI: cross-process same-task execution is declared an intentional limitation (enforced where cheap: clean guard).

## Implementation (smallest correct set)

1. `src/core/atomicStore.ts` — shared fsync'd atomic write (tmp → `handle.sync()` → rename) + strict JSON read; used by state, memory, failures.
2. `audit.ts` — crash-tail salvage (only a partial FINAL line is dropped), middle corruption → `corrupted` flag; `verify()` false on corruption; `append()` throws on corrupted chain (fail closed); per-file async mutex so concurrent appends keep sequential `seq`/`prevHash`.
3. `sessionMemory.ts` / `failureRecord.ts` — atomic persist; fail-closed `record()` (never silently overwrite a corrupt file); per-store async mutex (read-modify-write race → lost entries today).
4. `types.ts` + `state.ts` — `TaskState.inFlight: { nodeId, startedAt, attempt } | null` (write-ahead intent); `initialState` includes it.
5. `executor.ts` — persist `inFlight` BEFORE the provider call (extends existing `node_started` save); clear on completion/failure/block; completion effects ordered memory → audit → saveState (state = commit point, written last).
6. `workspace.ts` — `interruptedTaskScan(root)`; `cleanStaleTasks` retains task dirs with a fresh in-flight marker (active-task guard); orphan `*.tmp` (>1h) removed by clean.
7. `src/core/manifest.ts` — `workspace/.ai-os/manifest.json` `{ formatVersion: 1, createdAt, upgradedAt, taskCount }`; `upgradeWorkspace()`: validate existing task dirs, commit manifest only on full success, idempotent, never deletes old state.
8. `doctor.ts` — `taskStateCheck`: reports running/interrupted tasks (stale in-flight flagged).
9. `cli/index.ts` — `status <taskId>` shows in-flight/interrupted marker; `status` summary lists interrupted tasks; `clean` output notes retained active tasks.
10. `tests/phase6_persistence.test.ts` — see Test plan below.

## What is deliberately NOT persisted (documented, not built)

- **Quota snapshots** — provider truth with confidence/source/reset semantics; persisting them would fabricate freshness after restart. UNKNOWN stays UNKNOWN. A restart-semantics test proves no fabrication and no quota file.
- **Account enable/disable** — no CLI surface; state is reconstructed from provider defaults + policies each start; credentials never persisted (existing `CredentialResolver` is the only key path).
- **Encryption** — evaluated: after redaction the durable records contain task prompts/outputs/classifications, not secrets; no key source exists in a local-first CLI without a vault (would require prompting or a config file that itself stores a key = key-management burden without an identified threat). Documented as accepted limitation, consistent with Phase 5.

## State ownership model

- Durable: mission/plan/state (task dirs), traces, audit/memory/failures (root), manifest (`.ai-os/`).
- Ephemeral runtime: quota, account enabled/disable, provider instances, router state.
- Cache: nothing persisted; provider catalogs are re-fetched.
- Sensitive: everything passes `redactSecrets` before disk; credential values never leave `CredentialResolver`.

## Migration (P6)

Existing format = formatVersion 0 (unversioned). Migration to 1: validate every existing task dir (state.json parseable, taskId matches), count tasks, write manifest. Old state is never rewritten or deleted; source files remain byte-identical (proved by test). Repeated migration = no-op. Failed validation = no manifest commit, honest error, nothing deleted.

## Goals

- G1 atomic single-file writes everywhere (fsync'd tmp+rename).
- G2 audit: crash-tail salvage only; any other corruption → verify false; append fails closed.
- G3 write-ahead in-flight marker before provider calls; cleared after commit; no silent duplicate execution.
- G4 interrupted-task identification surface (doctor + status).
- G5 clean never deletes an actively executing task; orphan tmp removed.
- G6 manifest + upgrade with validation, idempotency, safe failure.
- G7 restart semantics verified: completed stays completed, memory/failures/audit reload + verify, quota UNKNOWN preserved, no credentials persisted.
- G8 concurrency: parallel task writes, parallel appends/records (serialized), clean-vs-active race.
- G9 full backward compatibility: 709 existing tests stay green; CLI contracts unchanged.

## Acceptance criteria (AC)

- AC1 torn-write simulation never leaves a corrupt target for state/memory/failures.
- AC2 audit partial-tail → verify true; middle corruption → verify false; append after corruption throws.
- AC3 while a node is executing, state.json contains `inFlight`; after completion it is cleared; resumed run makes 0 additional provider calls for completed nodes.
- AC4 interrupted task (crashed "running") is reported by doctor and status.
- AC5 clean retains active task (fresh in-flight) even with `--all`; removes orphan `*.tmp`.
- AC6 migration: old root → manifest v1 with taskCount, files byte-identical; re-run no-op; corrupted source → no commit, nothing deleted.
- AC7 restart: new system instance on same root — completed task stays completed; memory/audit/failures verify; quota null/UNKNOWN; no secret in any persisted artifact.
- AC8 parallel appends/records are serialized (chain intact, no lost records).
- AC9 full suite green (709 existing + new), doctor exit 0, check:secrets exit 0.

## Non-goals

SQLite/DB; encryption at rest; multi-process same-task execution; auto-resume of crashed tasks (identification + explicit manual re-run only); new CLI commands; quota persistence; account-state persistence; retention policy for audit history (unbounded append is preserved; queries stay bounded).
