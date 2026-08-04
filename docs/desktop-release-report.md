# AI OS — Desktop Release Report

## Verdict

**DESKTOP RELEASE READY WITH ACCEPTED LIMITATIONS**

The Desktop application is hardened, fully regression-tested, packaged (UNSIGNED), and the packaged artifact passes the same security smoke gate as the dev build. No release blockers remain. The remaining limitations are honest product gaps (below), none of which are security or correctness failures.

## Test Results (exact, run on this machine)

| Check | Result |
|---|---|
| `npm run test:desktop` | **63/63 pass** (suites: service, IPC, security, shortcut) |
| `npm test` (1st) | **886/886 pass** (Core, incl. new dist-scan exclusion test) |
| `npm test` (2nd) | **886/886 pass** |
| `npm run desktop:smoke` | **PASS** — renderer loaded, IPC surface present, navigation locked, quitting |
| `npm run desktop:package` | **PASS** — `dist/AI-OS-Desktop-win32-x64/` produced, icon embedded (`desktop:icon` → `--icon=desktop/assets/ai-os.ico`; verified via `ExtractAssociatedIcon`) |
| `npm run desktop:package:smoke` | **PASS** — packaged exe: renderer, preload, IPC, navigation lock, `AIOS_ROOT` honored |
| Desktop shortcut (real) | **PASS** — `C:\Users\AmgSoft\Desktop\AI OS.lnk` created via `create-shortcut.ps1`, `validate-shortcut.ps1` → `SHORTCUT_VALID`, launched via the `.lnk` (app processes started, then closed cleanly) |
| `npm run doctor` | **PASS** — النظام جاهز للعمل محليا (exit 0) |
| `npm run check:secrets` | **PASS** (0.8s; `dist/` excluded from scan) |
| `npm run test:integration` | **honest SKIP** — no live credentials (5 suites skipped) |

## Release Blockers

**None.** The one material regression found during this gate (secrets scan failing on packaged Electron binaries in `dist/`) was fixed in the scanner with a regression test.

## Accepted Limitations (documented, not security/correctness failures)

1. **No live provider credentials** — live integration honestly SKIPPED; provider availability shown as UNAVAILABLE/UNKNOWN; no fabricated claims.
2. **UNSIGNED BUILD** — no signing certificate; the packaged folder build is not production-signed (SmartScreen warning expected).
3. **Streaming UI not implemented** — Core has a streaming contract (executor uses `provider.stream`), but event plumbing from `executeMission` to the UI requires a Core API change; documented as a future integration point (desktop-release-hardening.md §6).
4. **Cancellation not implemented** — no task-level cancellation primitive exists in the Core; not faked (hardening §7).
5. **Approval UI not implemented** — Core has a real HITL gate (`ApprovalGate`, blocked state) but `master.executeMission` does not expose approvals; blocked tasks are honestly observed in the UI, no parallel architecture invented (§8).

## Key Facts Verified

- IPC: 13 allowlisted operations, single channel, sender-validated, params schema-validated (unknown fields rejected), outputs typed and secret-free, errors classified + redacted (dispatch catch fixed in this gate).
- Electron: sandbox, contextIsolation, no Node in renderer, no window.open, no navigation away from the local renderer (smoke-asserted with real escape attempts).
- Credentials: never reach the renderer; packaged artifact contains no `private/` and no secret stores (asar inspected).
- State authority: UI observes only; completed/failed/interrupted/corrupted paths verified; no auto-resume.
- Windows: spaces+Unicode roots, Arabic/emoji objectives, near-limit inputs, `AIOS_ROOT` override — all verified; no Unix assumptions.
- Lifecycle: startup (incl. corrupted private state), pre-start failure, idempotent start, shutdown, repeated launch, packaged launch — verified; no orphaned processes (no sidecar, smoke exits 0/1).
- Observability: classified + redacted errors; minimal bounded console logging; no credential-capturing file logs.
- Shortcut/icon: reproducible zero-dep icon (`scripts/make-ai-os-icon.mjs` → `desktop/assets/ai-os.ico`, 256×256, embedded in exe); COM-based create/validate scripts resolve the real Desktop (`[Environment]::GetFolderPath("Desktop")`), no admin, spaces-safe; validator blocks dev-shell targets (node/npm/powershell/cmd/electron/wscript/cscript) and dev args (--smoke/test/node/npm/install); 6 hermetic tests; real `AI OS.lnk` on the user Desktop created, validated, and launch-tested.
- Core reliability: one Windows-only flake fixed this gate — `atomicStore.renameWithRetry` budget widened (7 attempts, capped 400 ms) after consecutive EPERM temp-rename failures under AV/indexer lock contention; Core re-verified 886/886 × 2.

## Documentation

- `docs/desktop-release-hardening.md` — full audit: security, IPC table, credentials, lifecycle, streaming/cancellation/approval gaps, Windows paths, packaging, configuration, observability, tests, defects fixed.
- `docs/desktop-plan.md` / `docs/desktop-report.md` — historical MVP records, not rewritten.
- `docs/desktop-architecture.md` — architecture record, unchanged.
- `docs/live-provider-verification-report.md` — updated with the shortcut/icon gate re-verification (credential audit repeated: still no credentials, still blocked).

## Future Product Requirements (documented separately, NOT built)

- Streaming task events from Core execution to the Desktop UI.
- Task cancellation primitive in the Core (provider-level AbortSignal only).
- Approval decision surface (Core gate exists; expose approvals through master).
- Signed installer and auto-update.

## Post-Release Addendum (2026-08-03) — Phase 19: UI/UX Hardening & Agent Foundation

- **Renderer hardening**: fixed 36 double-encoded mojibake sequences in
  `app-main.js` (em-dash/ellipsis/middle-dot); full renderer scan now 0;
  regression test added.
- **Error classification**: renderer `ERROR_KINDS` now mirrors the Core IPC
  18-code set with honest tones and per-code labels; 3 legacy renderer-only
  codes removed; locale keys refreshed (exact parity at 489 keys × 5).
- **Mode system**: Normal/Developer toggle (persisted, `#tb-mode`, palette
  action, Ctrl+Shift+M, settings select). Screen registry unchanged (additive).
- **Agent Foundation (Core, additive)**: `src/core/agentRegistry.ts` registers
  exactly the 8 planner agents; `agentPlanView` projects plan nodes to agent
  edges; exposed via `system.agents` / `system.agentPlanView`. No IPC surface
  change.
- **Gates**: `npm test` **906/906** (897 baseline + 9 new), `npm run test:desktop`
  **128/128** (125 + 3 new), `npm run doctor` exit 0, `npm run check:secrets`
  PASS. Report: `docs/phase-19-report.md`.
- The release verdict above (DESKTOP RELEASE READY WITH ACCEPTED LIMITATIONS)
  remains valid; this addendum documents the first post-release evolution pass,
  all additive.
