# AI OS — Desktop Release Hardening

Scope: harden the closed Desktop MVP for a real Windows release. No new features; every change below is a justified hardening fix with a regression test.

## 1. Security Audit (Electron)

Verified configuration (unchanged where already correct):
- `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, `webSecurity: true`, `allowRunningInsecureContent: false`, `webviewTag: false`, `spellcheck: false`.
- Renderer CSP: `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'` — no remote code, no network from the renderer.
- Preload is CommonJS (`preload.cjs`, sandbox requirement) exposing exactly one frozen `window.aios` object; no generic `invoke` passthrough, no `require`, no fs/shell surface.
- Renderer is untrusted presentation: all values via `textContent` (no `innerHTML`), errors classified in the banner.

**Fixes applied:**
1. **Navigation locking (new)**: `setWindowOpenHandler(() => ({ action: "deny" }))` + `will-navigate` preventDefault in `lockNavigation()` (desktop/main.ts). Verified by the smoke gate with a real `window.open` and a `location.href` file:// escape attempt — both blocked (URL unchanged).
2. **Sender validation (new)**: `ipcMain.handle` rejects calls from any `webContents` other than the main window.
3. **Single allowlist source (new)**: the 13-op allowlist was duplicated in main.ts; moved to `parseInvokePayload()` in desktop/ipc/handlers.ts which uses the `OPERATIONS` registry — drift between boundary parser and validator is now impossible and tested.
4. **Dispatch error redaction (fixed)**: `dispatch`'s catch returned raw `String(error)` unredacted. Now `classifyError(error, "INTERNAL")` — secret-bearing raw backend errors are classified and redacted before reaching the renderer. Regression-tested with stub services throwing secret-shaped errors.

## 2. IPC Audit (all 13 operations)

Common properties for every operation: params validated in `desktop/ipc/validate.ts` (unknown fields rejected, types checked, lengths bounded: objective 4000, taskId `[A-Za-z0-9_-]{1,80}`, arrays ≤20×500 chars, audit limit ≤200); typed view output (never includes secrets); errors via `AppError` classification; privilege level uniform (renderer).

| op | input | validation | Core call | output |
|---|---|---|---|---|
| app.info | – | none allowed | – | AppInfoView (versions, root) |
| system.status | – | none allowed | statusReport + taskObjective | SystemStatusView |
| task.create | objective + optional intake fields | strict schema | intake.createMission | CreateTaskView (or questions) |
| task.start | same intake schema | strict schema | master.executeMission | StartTaskView |
| task.get | taskId | pattern | stateStore.loadState/loadPlan, traceStore | TaskDetailView (corrupted-safe) |
| task.list | – | none allowed | listTaskDirs + loadState | TaskSummaryView[] (bounded 50) |
| providers.list | – | none allowed | healthCheck(false), registry | ProviderView[] (no secrets) |
| models.list | – | none allowed | modelRegistry.getAll | ModelView[] |
| quota.list | – | none allowed | account.quota | QuotaView[] (UNKNOWN honest) |
| audit.read | taskId?, limit? | pattern + bound | auditTrail readRaw/verify | AuditView (integrity) |
| memory.read | taskId | pattern | sessionMemory read/digest/verify | MemoryView (integrity) |
| failures.list | – | none allowed | failureLedger listAll/isCorrupt | FailuresView (integrity) |
| doctor.run | strict? | boolean | runDoctor(root,{strict}) | DoctorView[] (PASS/FAIL) |

Rejected at the boundary (all regression-tested): malformed payloads, unknown ops (`shell.exec` etc.), non-object params, unknown fields on every op, path traversal (`../`), taskIds with slashes/spaces, provider/model/apiKey/endpoint/auth fields on task.start, raw CompletionRequests, oversized inputs, credential-shaped values.

## 3. Credential Security

Verified by tests (`desktop/tests/security.test.ts`): no view or error output can contain API keys, OAuth tokens, Authorization headers, JWT, DPAPI or secret-store contents — including when env credentials exist. The desktop creates no second credential manager; `AiAccountManager`/`AiConnectionManager` (Core) remain authoritative and are used read-only. The package ships without `private/` (verified in the packaged asar: no accounts.local.json).

## 4. Task Execution & State Authority

- UI is observer only: create → Core intake validation → Core execution → persisted authoritative state → UI reads back through `task.get`/`task.list`/`system.status`.
- Tested: completed, failed (all providers unavailable), interrupted (stale in-flight → degraded health + warning, never fabricated healthy), corrupted state (getTask returns corrupted=true, no crash), repeated refresh, restart (`start()` idempotent; new process reads persisted state).
- No auto-resume implemented (Core does not support it); interrupted tasks are surfaced for review.

## 5. Application Lifecycle

- Normal startup, startup with corrupted `private/accounts.local.json` (tolerated — Core resilience), Core-start failure (window opens, dispatch returns clean `INTERNAL` "system not started"), pre-start dispatch, shutdown via `window-all-closed`/`before-quit`, repeated launch, `--smoke` auto-quit.
- No orphaned processes: single window, no sidecar/child processes; smoke mode exits via `app.exit()` with exit code 0/1.
- Renderer reload: `ipcMain.handle` registration is startup-only; reload re-establishes the same surface (no duplicate listeners).

## 6. Streaming Gap (documented)

Core HAS a streaming contract: `provider.stream(request, onEvent)` used by the executor when `preferStreaming` (src/core/executor.ts:370; mock providers implement it — tested). However, `master.executeMission()` does not plumb stream events to its caller, so a Desktop streaming UI would require a Core API change (event delivery from executor → master → DesktopService → IPC). Per scope rules this is **documented, not built**. Future integration point: extend `executeMission` options with an event sink; Desktop renders events via `webContents.send` on a dedicated channel. The UI currently shows the trace tail after completion.

## 7. Cancellation Gap (documented)

No task-level cancellation primitive exists in the Core — `AbortSignal` exists only on provider `CompletionRequest` (src/core/types.ts:320) and fetch timeouts. No fake cancel button, no process kills. Documented as a future product requirement.

## 8. Approval / Human-in-the-Loop (documented)

Core HAS a genuine approval interception: `ApprovalGate.requiresApproval` (src/core/approval.ts) → executor blocks a node when `options.approvals?.[current.nodeId] !== true`, recording the request and setting state `blocked` (src/core/executor.ts:167-185). But `master.executeMission()` does not expose `options.approvals`, so a Desktop approve action requires a Core change. The Desktop **observes** blocked tasks honestly (state badge "محظور", approvals array visible in detail). Future integration point: expose approvals through master or an approve operation; no parallel approval architecture invented.

## 9. Windows Path / Filesystem Audit

Tested (desktop/tests/service.test.ts): project root with spaces + Unicode/Arabic name, Arabic/emoji objective with mixed punctuation end-to-end (task completes, state/audit/memory readable), objective near the 4000-char IPC limit, `AIOS_ROOT` env override honored (verified in packaged smoke). No hardcoded Unix assumptions in the desktop layer; atomic writes and task-dir layout are Core-owned (unchanged, no evidence of a problem). `dist/` is excluded from the doctor secrets scan (below).

## 10. Packaging

- Tool: `@electron/packager` (devDependency) → `npm run desktop:package` produces `dist/AI-OS-Desktop-win32-x64/` (unsigned folder build, Electron 43.2.0).
- `npm run desktop:package:smoke` repackages and runs the packaged exe with `--smoke` and `AIOS_ROOT` pointed at a temp dir: renderer loads, preload works, IPC works, navigation locked, root honored.
- Package contents verified: renderer, preload, Core (`src/`), package.json present; `private/`, accounts.local.json, tests, docs, workspace state excluded.
- **UNSIGNED BUILD** — no code-signing certificate available; the artifact is not production-signed. Documented, not hidden.

## 11. Configuration

No source edits or bundled-file modification required. Project root: `process.cwd()` or `AIOS_ROOT` env override (packaged app reads user env at runtime). Credentials: environment-backed Core auth remains authoritative (`AiAccountManager`/`AiConnectionManager`); the desktop reads status metadata only (`configured`/`not configured`, `enabled`/`disabled`, `available`/`unavailable`).

## 12. Observability

- Backend errors: classified (`AppError` codes) and redacted (`classifyError` + Core `redactSecrets`) before any IPC output; verified by tests.
- Renderer errors: shown in the banner as `خطأ [CODE]: message`; no stack leaks.
- Logging: minimal console output (startup failures, smoke results). No file logging by design — avoids capturing credentials on disk; console lines are redacted and bounded.
- Doctor view maps PASS/FAIL from Core checks; strict mode mirrors `check:secrets`.

## 13. Test Quality

Added regression tests only for real gaps found:
- IPC boundary: `parseInvokePayload` accept/reject matrix; drift-proofing between allowlist and validator.
- Security: raw secret-bearing backend errors redacted at dispatch; classified AppError passthrough.
- Lifecycle: corrupted private state tolerated; pre-start dispatch fails cleanly; idempotent start; interrupted task surfaced as warning; failures-view integrity VALID/UNAVAILABLE.
- Windows: spaces+Unicode root, Arabic/emoji objectives, near-limit objectives.
- Doctor scan: `dist/` build output excluded from the secrets scan (Electron binaries contain false-positive strings — this broke `check:secrets` until fixed), real secrets outside `dist/` still flagged.
- Smoke gate (desktop/main.ts `runSmokeAssertions`): frozen bridge, IPC round-trips, `window.open` denied, navigation blocked, `AIOS_ROOT` honored — run against both dev (`electron .`) and packaged exe.

## 14. Defects Fixed During This Gate

1. UTF-8 mojibake in desktop/service/appService.ts Arabic strings (PowerShell round-trip corruption during earlier work) — user-facing text restored.
2. `dispatch` unredacted raw-error path — now classified + redacted.
3. `listFailures` integrity always reported UNAVAILABLE when no corruption — now VALID/INVALID/UNAVAILABLE by actual record state.
4. Unwired `probeProvider` surface removed; `AppInfoView.workspaceRoot` now reports the real task storage root.
5. Navigation/window.open unguarded — locked; sender validated; allowlist single-sourced.
6. `dist/` not excluded from secrets scan — excluded (fix + regression test).
7. Renderer detail-view polling could spawn duplicate chains — token guard added.
