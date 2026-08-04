# AI OS — Desktop Application Report

## 1. Verdict
**DESKTOP MVP COMPLETE — VERIFIED.** Core untouched and green; desktop layer fully headless-tested and Electron-smoke-tested; accepted limitations documented.

## 2. Deliverables
| Artifact | Purpose |
|---|---|
| `desktop/ipc/contracts.ts` | `ErrorCode` union (18 codes), `AppError`, `classifyError` (redacting), `OPERATIONS` allowlist (13 ops), typed views |
| `desktop/ipc/validate.ts` | Input validation: unknown-field/wrong-type/oversize rejection, `TASK_ID_PATTERN` |
| `desktop/service/appService.ts` | The only Core consumer: builds Phase-2 system (mirrors CLI `buildSystem` incl. OAuth accounts), wraps Core APIs in views, redacts |
| `desktop/ipc/handlers.ts` | Pure `dispatch(service, operation, params)` over channel `aios:invoke` |
| `desktop/main.ts` | Electron main: sandboxed window, allowlisted handler, `--smoke` mode |
| `desktop/preload.cjs` | CJS sandbox preload exposing only the frozen `window.aios` API |
| `desktop/renderer/` | 11 screens (dashboard, tasks, new, providers, models, quota, audit, memory, failures, doctor, settings); Arabic RTL; CSP; `textContent` only |
| `desktop/tests/` | 46 headless tests: service (24), IPC (11), security (11) |

## 3. Verified Facts (all run on this machine)
- `npm run test:desktop` → **46/46 pass** (suites: service, IPC, security).
- `npm test` → **885/885 pass** (Core unchanged).
- `npm run desktop:smoke` → `renderer loaded, IPC surface present, quitting.` (Electron v43.2.0 launches; window opens; preload bridge active).
- Provider views contain no secret shapes; hostile IPC payloads rejected (`VALIDATION_FAILED`); corrupted side stores surface as `UNAVAILABLE`/`INVALID` without crashes; `task.start` rejects provider/model/apiKey fields.

## 4. Key Design Facts
- **Two-tier**: Electron renderer (sandboxed, no Node) → `window.aios` → `ipcMain.handle("aios:invoke")` → pure dispatch → `DesktopService` → Core (`createPhase2SystemWithAccounts`, `master.executeMission`, `intake.createMission`, `statusReport`, `runDoctor`, `auditTrail`/`sessionMemory`/`failureLedger`).
- **No invented behavior**: `UNKNOWN` quota reported as unknown; no cancellation button (Core has no task-level cancel); streaming is Core-owned (`executor` uses `provider.stream`), UI shows results and trace tails.
- **Correct root semantics learned during verification**: tasks and side stores live directly under the project root (`task_*` dirs, `*.audit.jsonl`, `*.memory.json`) — `statusReport`/`listTaskDirs` take the project root, not a `workspace/` subdir.
- **Doctor**: `runDoctor(root, {strict})` maps to PASS/FAIL views; strict on the real project root passes (mirrors `check:secrets`).

## 5. Test Corrections During Development (honest fixes)
- `createTask` validates intake only; nothing persists until execution → `getTask` before `startTask` returns `exists: false`.
- A persisted `failed` task degrades **per-task** health; workspace health degrades only on interrupted/corrupted/orphaned/stale.
- Strict doctor passes only on a root containing the required files (`package.json`, CLI, `.env.example`, `private/accounts.local.json`) → strict test runs against the real project root (read-only).
- Failure path exercised honestly via mock provider `unavailable` flags (all providers down → `startTask` returns `failed`, no crash).

## 6. Accepted Limitations
- No task cancellation (Core has none), no live streaming UI, no approval UI (Core state surfaced only).
- Credential management stays with Core/CLI (`private/`); desktop reads status only.
- No signed installer or auto-update; packaging is a documented local build step.
- Renderer is fully offline (`connect-src 'none'`); no remote assets or analytics.

## 7. Full Gate Record
| Check | Result |
|---|---|
| `npm test` (Core) | 885/885 ×2 (before and after desktop work) |
| `npm run test:desktop` | 46/46 |
| `npm run desktop:smoke` | PASS (renderer loaded, IPC present) |
| `npm run doctor` / `check:secrets` | 0 (clean) |
| `npm run test:integration` | SKIP (no real API keys — honest skip, unchanged from Core gate) |
