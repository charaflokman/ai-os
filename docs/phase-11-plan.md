# Phase 11 — Security Hardening: Plan

Status: **COMPLETE — VERIFIED** · Date: 2026-08-01 · Baseline: 796/796 · Final: **809/809 pass, 0 fail**

## Goal

Close the security loose ends identified in the hardening audit: verify transports (TLS-only for non-local providers, loopback-only plaintext), prove the disabled-account gate is applied before any network/credential work on every surface (execute, stream, healthCheck, countTokens), lock the redaction guarantees (at write time, at hashing time, at CLI output), harden fetch calls against redirect smuggling, and prove protected files can never land in the workspace layout.

## Audit (Step B–D): what was found

Independent audit of all five real adapters plus the CLI and storage layers:

- **Transports already correct**: all non-local base URLs default to `https://`; ollama defaults to loopback `http://localhost:11434/v1`; base URL is constructor-only — there is no environment-variable override anywhere (`_BASE_URL` grep across `src/` = 0 hits), so supply-chain/smuggling via env is impossible.
- **Disabled-account gate already first**: `execute`, `stream`, `healthCheck(optInRealRequest)` and `countTokens` all check `account.enabled` before `ensureKey()` or any fetch in all five adapters. Phase S G2/E3 and phase 2.9 A4/E5 already lock execute/stream for disabled accounts; `countTokens` ESTIMATED-without-network and health UNAVAILABLE are locked for Gemini (phase 2.7 Z) but not consolidated across all adapters.
- **Redirect policy missing**: none of the 10 `fetchImpl(...)` call sites set `redirect`, so the default `follow` applies — a redirecting endpoint could carry credentials (Authorization/x-api-key headers) to a different origin. Needed `redirect: "error"` on every call site.
- **Rate-limit headers allowlisted but unredacted**: `collectRateLimitHeaders` keeps only `x-ratelimit-*`/`anthropic-ratelimit-*`, but values pass through unredacted. Defense-in-depth: values are now redacted at collection time.
- **Redaction already strong**: audit entries redacted before hashing (`audit.ts:160` + canonical payload), traces redacted at write (`tracing.ts:49`), failure records, memory, tools, context sections, evaluator, liveVerify and security-scanner snippets all redacted; keys are never persisted to `getAccount()`.
- **Protected files**: no write site in `src/` targets `.env`/`.pem`/`.key`/`id_rsa`/`credentials` names (grep = 0 hits); workspace layout is managed solely through `ensureTaskWorkspace`; `doctor` is the only creator of the `.ai-os` manifest.
- **Stream closed-reader**: the whole stream loop is inside try/catch; a throwing consumer escapes via the catch path — `stream()` settles instead of hanging (verified by test E1).
- **CLI output**: `status --json` must never echo credential env values (locked by test C4 with fake keys injected).

## Changes made

1. `src/providers/{openai,anthropic,openrouter}/openaiProvider|anthropicProvider|openrouterProvider.ts` and `src/providers/local/ollamaProvider.ts` — added `redirect: "error"` to all 10 `fetchImpl` call sites (execute POST, stream POST, health GET, openrouter `/key` GET).
2. Same four files — `collectRateLimitHeaders` values passed through `redactSecrets` (redacted at collection time).
3. New `tests/phase11_security_hardening.test.ts` (13 tests, 5 blocks):
   - **A. Transport hardening**: https defaults + ollama loopback; env-var base-URL override attempts are ignored; every fetch call carries `redirect: "error"` (execute + stream, all four HTTP adapters).
   - **B. Disabled-account pre-network gate**: bomb-fetch across all five adapters — execute → POLICY_BLOCK, stream → POLICY_BLOCK error event with `latencyMs 0`, countTokens → ESTIMATED, healthCheck(true) → UNAVAILABLE; exact single-error-event shape.
   - **C. Redaction**: `redactSecrets` corpus (keys/JWT/bearer/`api_key:` JSON/`key=` query/PEM); trace files redacted at write; audit entries redacted before hashing with chain integrity intact; CLI `status --json` never echoes credential values.
   - **D. Protected files**: full CLI lifecycle (start → status → task → doctor → clean --all) in an isolated fixture — read-only commands write nothing, manifest appears via doctor, clean preserves only `.ai-os`, zero protected filenames anywhere in the tree; static scan proves no write site in `src/` targets a protected name.
   - **E. Stream closed-reader**: a throwing consumer cannot hang `stream()`; stream error events are redacted before delivery.

## Exit criteria (§11.1–§11.5) — status

- §11.1 Transports: non-local = https, local = loopback-only, no env override — **verified** (A1–A2).
- §11.2 Disabled-account gate before network/credential work on every surface — **verified** (B1–B2, plus pre-existing G2/E3/A4/E5).
- §11.3 Redaction at write/hash/output time — **verified** (C1–C4, plus pre-existing audit/trace guarantees).
- §11.4 Redirect hardening — **verified** (A3).
- §11.5 Protected files never in workspace; layout via `ensureTaskWorkspace` only — **verified** (D1–D2, plus phase 6/3.0 layout guardrails).

## Validation

- `npm test`: **809/809 pass, 0 fail** (796 baseline + 13 new; zero regressions from the source edits).
- `npm run doctor` exit 0 · `npm run check:secrets` exit 0 · `npm run test:integration` exit 0 (honest skip, no credentials).
- Repo `workspace/` after the final run contains only `.ai-os`.

## Exit gate classification

**COMPLETE — VERIFIED.** No residual defects; no weakened assertions; no new dependencies; no behavioral change to any success path (redirect and redaction are strictly tightening).
