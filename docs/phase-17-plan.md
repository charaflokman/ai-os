# Phase 17 — Universal AI Account Connection (Plan)

Status: in progress (report: phase-17-report.md).

## Objective

Turn Phase 16 accounts into a practical UX: connect as many AI providers as
possible WITHOUT typing an API key, whenever an official alternative auth
(OAuth) exists. Constraints:

- official auth only — nothing invented, no bypasses (billing, quota, limits);
- Google identity stays a separate layer (app login only, never AI auth);
- honest statuses everywhere (UNKNOWN/UNVERIFIED never faked);
- no secret ever enters state, trace, audit, logs, or Git;
- secure at-rest storage (Windows DPAPI) with honest fallbacks;
- router integration without core depending on providers;
- regression-safe: no deleted tests, no weakened assertions, no new
  dependencies, existing CLI behavior preserved;
- documented + exit-gated (per-provider classification + 10 answers).

## Provider-by-provider discovery (official docs, 2026-08-02)

| Provider | Official auth | OAuth available | Note |
| --- | --- | --- | --- |
| Gemini | API key + OAuth | YES (google_oauth) | Generative Language API accepts Google OAuth access tokens (scope `generative-language`) on REST `Authorization: Bearer`. Needs GCP project + consent screen + loopback client. Files upload still requires API key (official docs + AI forum #77699). `https://ai.google.dev/gemini-api/docs/oauth` |
| OpenRouter | API key + OAuth | YES (openrouter_pkce) | `openrouter.ai/auth?callback_url&code_challenge` → `POST /api/v1/auth/keys` → user-controlled API key (shown once). Localhost callbacks any port, no client id. Billing stays on the user's account (official mechanism). No documented revoke endpoint. `https://openrouter.ai/docs/guides/overview/auth/oauth` |
| OpenAI | API key | NO | No platform `/oauth/authorize` for third-party apps; Codex OAuth is an unofficial pattern — not relied on. |
| Anthropic | API key | NO | No third-party OAuth program; subscription (Free/Pro/Max) OAuth in third-party tools is banned (Consumer ToS, Jan 2026 activation, Feb 2026 enforcement); Claude Code flow is internal/unofficial. |
| Ollama (local) | local | n/a | Local daemon, no key. |

Implementation status classification per provider (exit gate):

| Provider | Classification | Evidence |
| --- | --- | --- |
| gemini | IMPLEMENTED — UNVERIFIED | OAuth client + REST provider implemented; no live credentials on this machine |
| openrouter | IMPLEMENTED — UNVERIFIED | OAuth client implemented; no live credentials on this machine |
| openai | API KEY REQUIRED | No official OAuth (documented) |
| anthropic | API KEY REQUIRED | No official OAuth (documented) |
| local | LOCAL | Ollama daemon, no key |
| google-identity | IMPLEMENTED — UNVERIFIED (not an AI provider) | App login only, Phase 16 |

Free tier: `gemini-2.5-flash`, `gemini-2.0-flash` (AI Studio free tier,
documented) → FREE TIER — UNVERIFIED (no live verification). OpenRouter free
models are not claimed (FREE TIER — UNVERIFIED only where officially
documented; none asserted).

## Design decisions

| Decision | Choice | Why |
| --- | --- | --- |
| Shared OAuth machinery | `src/core/oauth.ts`: PKCE (S256), one-shot loopback (127.0.0.1), exchange/refresh/revoke helpers | one implementation for identity + every provider OAuth |
| Gemini OAuth transport | official REST `generateContent`/`countTokens` with `Authorization: Bearer` | `@google/genai` SDK has no user-OAuth token slot for the non-Vertex API (checked v2.15.0 types) |
| OpenRouter OAuth | PKCE at `/auth`; key exchange at `/api/v1/auth/keys`; disconnect = local delete only, revoke documented as unavailable | official flow; no fake "revoked" claim |
| Secret storage | SecretStore (DPAPI) under `<root>/.ai-os/secretstore/`; memory fallback honest; accounts.json holds key NAMES only | no plaintext at rest; no secret in Git |
| Presence cache | `bindSecretPresence` boolean cache, default false | unauthenticated accounts excluded from routing until proven present |
| Router integration | optional `accountGate` (unchanged) + `oauthAccounts` specs with `makeProvider` factories | core/system never imports an OAuth client; gate is the authority |
| Connection facade | `AiConnectionManager` (connect/verify/disconnect/status/select/gate) over AiAccountManager | one UX for OAuth + env + local |
| Status reasons | NOT_CONNECTED / NO_CREDENTIAL / OAUTH_REQUIRED / UNAVAILABLE / OFFLINE / DISABLED / QUOTA_EXHAUSTED / FAILED | user-actable reasons, never a secret |
| Phase 16 surface | `OFFICIAL_AUTH_FACTS` untouched (tests pin `gemini.kind === "api_key"`); OAuth facts live in `providerDiscovery.ts` | zero regression |

## Files (new)

- `src/core/oauth.ts` — shared PKCE/loopback/exchange/refresh/revoke.
- `src/core/providerDiscovery.ts` — CONNECTION_FACTS + connectionFactFor.
- `src/core/connectionManager.ts` — AiConnectionManager (unified facade).
- `src/providers/gemini/geminiOauth.ts` — GeminiOAuthClient.
- `src/providers/openrouter/openrouterOauth.ts` — OpenRouterOAuthClient.
- `src/providers/gemini/geminiOAuthProvider.ts` — GeminiOAuthProvider (REST Bearer) + createGeminiOAuthAccount.
- `tests/phase17_account_connection.test.ts` — behavioral tests.

## Files (modified)

- `src/core/identity.ts` — refactored onto shared oauth.ts (behavior unchanged, Phase 16 tests stay green).
- `src/providers/gemini/geminiProvider.ts` — exported `classifyGeminiError` (shared).
- `src/providers/openrouter/openrouterProvider.ts` — optional `keyProvider` (OAuth-derived key) beside env key.
- `src/core/accountManager.ts` — `registerOauth`, `bindSecretPresence`, registration fields `credentialKind`/`secretStoreKey`, OAuth-aware views/gate.
- `src/core/system.ts` — `oauthAccounts` spec (provider factory injected by connection layer).
- `src/cli/index.ts` — `accounts connect|disconnect|status|verify`; OAuth accounts wired into the phase2 system.

## Behavioral tests (tests/phase17_account_connection.test.ts)

PKCE validity; loopback state validation/missing-state/mismatch; token
exchange failure; token expiry + refresh; secret persistence (memory store,
key names only in accounts.json); Gemini/OpenRouter connect flows; multi
account; disable; disconnect (revoke where supported); FAILED on lost
credential; OAUTH_REQUIRED / NO_CREDENTIAL statuses; connect rejection for
non-OAuth providers + google-identity isolation; REST authorization-header
execution;
provider AUTH_ERROR; OpenRouter keyProvider + env fallback; router gate
exclusion/presence; free-tier honesty; redaction; corrupted state; fact
classifications; Phase 16 pin preservation.

## Exit gate (answered in report)

Per-provider classification (VERIFIED / IMPLEMENTED — UNVERIFIED / API KEY
REQUIRED / OAUTH AVAILABLE / NOT SUPPORTED / UNAVAILABLE / LOCAL / FREE TIER
— UNVERIFIED / FREE TIER — VERIFIED) + 10 questions.
