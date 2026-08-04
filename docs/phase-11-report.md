# Phase 11 — Security Hardening: Report

Status: **COMPLETE — VERIFIED** · Date: 2026-08-01 · Baseline: 796/796 · Final: **809/809 pass, 0 fail**

## 1. What changed (by file)

### `src/providers/openai/openaiProvider.ts`, `src/providers/anthropic/anthropicProvider.ts`, `src/providers/openrouter/openrouterProvider.ts`, `src/providers/local/ollamaProvider.ts` — redirect hardening + header-value redaction

- All 10 `fetchImpl(...)` call sites (execute POST, stream POST, ollama health GET, openrouter `/key` GET) now pass `redirect: "error"`. The default fetch behavior is `follow`; a redirecting endpoint would re-send `Authorization` / `x-api-key` / `authorization` headers to a different origin. With `redirect: "error"` the request fails locally instead. Behavioral change is strictly tightening: a successful exchange never depends on following a redirect.
- `collectRateLimitHeaders` (one per provider, allowlisted to `x-ratelimit-*` / `anthropic-ratelimit-*`) now runs every collected value through `redactSecrets` at collection time, so header material entering `metadata.rateLimitHeaders` (and from there quota reconciliation and any trace/audit surface) is already clean.
- No import changes were needed for openai/ollama/openrouter (they already imported `redactSecrets`); anthropic already imported it.

### `tests/phase11_security_hardening.test.ts` (new, 13 tests, 5 blocks)

- **A. Transport hardening (A1–A3)**: non-local providers default to `https://api.*`, ollama defaults to `http://localhost:11434/v1`; setting `*_BASE_URL` env vars changes nothing (constructor-only base URL — verified both behaviorally and by the absence of any `_BASE_URL` reference in `src/`); a fetch guard that throws unless `redirect === "error"` passes execute on all four HTTP adapters and stream on OpenAI.
- **B. Disabled-account pre-network gate (B1–B2)**: bomb-fetch (network throws on contact) across all five real adapters with `enabled: false` — `execute` → `POLICY_BLOCK`, `stream` → single `kind:"error"` `POLICY_BLOCK` event with `latencyMs: 0`, `countTokens` → `ESTIMATED`, `healthCheck(true)` → `UNAVAILABLE`. Confirms the Phase 11 gate edits: `stream()` checks `account.enabled` before `ensureKey()` and any request construction.
- **C. Redaction (C1–C4)**: `redactSecrets` corpus (sk- keys, AIza keys, AKIA, gh*, JWTs, `Bearer` tokens, `"api_key":"…"` JSON, `key=…` query style, PEM blocks); trace files redacted at write time (`LocalTraceStore.record`); audit entries redacted before hashing and persisting with the chain still verifying; CLI `status --json` run with five fake credential env vars set never echoes any of them.
- **D. Protected files (D1–D2)**: full CLI lifecycle in an isolated fixture — `start` and `status --json` write nothing to `workspace/`; `task` creates only task dirs + side-stores; `doctor` creates `.ai-os/manifest.json` (format version 1); `clean --all` removes task data and preserves only `.ai-os`; the whole tree scan finds zero `.env*`, `*.pem`, `*.key`, `id_rsa*`, `credentials*` files. A static scan of `src/` asserts no `writeFile`/`appendFile`/`createWriteStream` site ever targets a protected filename.
- **E. Stream closed-reader discipline (E1–E2)**: an `onEvent` consumer that throws cannot hang `stream()` (settles within the race window); stream error events are redacted before delivery.

## 2. Audit findings resolved in this phase

| Finding | Severity | Resolution |
|---|---|---|
| No fetch call site set `redirect` — credentials could follow a redirect to another origin | medium | `redirect: "error"` on all 10 call sites (A3) |
| Rate-limit header values unredacted after allowlist collection | low | values redacted at collection time in all four HTTP adapters |
| Disabled-account gate coverage not consolidated across all surfaces | low | B1/B2 consolidate execute+stream+countTokens+healthCheck with bomb-fetch for all five adapters |
| CLI output leak risk when real keys are present in the environment | low | C4 locks `status --json` never echoes credential values |
| Protected-file guardrail existed only as layout conventions | low | D1/D2 turn it into executable invariants |
| Stream consumer error could appear to hang | low | E1 proves the catch path settles promptly |

## 3. Confirmed already-correct (audit closed, no change needed)

- Base URLs are constructor-only; no `*_BASE_URL` env override exists anywhere in `src/` (behavioral test A2 + zero grep hits).
- Disabled-account gate precedes `ensureKey()` and all network in `execute`/`stream`/`healthCheck`/`countTokens` in all five adapters (ollama: `:175-189`; openai: `:148,:222,:475`; anthropic/gemini `countTokens` gate at `:124`/`:99`).
- `redactSecrets` is applied at every persistence boundary: audit (`audit.ts:160` + canonical payload), traces (`tracing.ts:49`), failure records, session memory, tool outputs, context sections, evaluator, liveVerify details, security-scanner snippets.
- Fail-closed non-2xx handling and `classifyError` before every thrown error; stream parse errors routed through `onEvent({ kind: "error" })`.
- Workspace layout writes go through `ensureTaskWorkspace` only; `.ai-os` is created solely by `doctor`/manifest upgrade.

## 4. Validation

- `npm test`: **809/809 pass, 0 fail** (796 baseline + 13 new; zero regressions from the redirect/redaction source edits).
- `npm run doctor` exit 0 · `npm run check:secrets` exit 0 · `npm run test:integration` exit 0 (honest skip, no credentials).
- Repo `workspace/` after the final run contains only `.ai-os`.

## 5. Accepted limitations (documented, not defects)

- Gemini transport hardening is by construction: it uses the `@google/genai` SDK client, not raw fetch, so the `redirect: "error"` rule applies to the four HTTP adapters only; SDK-level redirect behavior is outside our control and unexercised without credentials (Phase 14).
- `status --json` leak-freedom (C4) is verified with fake keys against the empty-workspace surface; richer account/credential states are exercised only with mocks, as real keys are absent by policy.
- Live end-to-end verification of the hardened adapters remains UNVERIFIED pending Phase 14 (no credentials in this environment); behavior is locked by bomb-fetch and mocked transports.
