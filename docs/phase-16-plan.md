# Phase 16 — Unified Accounts & Identity (Plan)

Status: completed (see phase-16-report.md).

## Objective

Unify account management for AI providers (official auth only) and add a
Google identity for the app user, with:
- identity strictly separated from AI-provider authentication,
- honest free-model classification (never a fake FREE),
- router/account integration without breaking existing behavior,
- an independent security audit and a 9-question exit gate.

## Design decisions

| Decision | Choice | Why |
| --- | --- | --- |
| Google login mechanism | OAuth 2.0 Authorization Code + PKCE (S256) over loopback 127.0.0.1, `access_type=offline&prompt=consent` | official, no web server needed, local-first |
| Google identity scope | `openid email profile`; used for THIS app's login only | never an AI-provider credential |
| Refresh token persistence | Windows DPAPI (CurrentUser) via one-shot PowerShell through stdin/stdout pipes; memory-only fallback with documented limitation | no plaintext secrets at rest, honest when unavailable |
| AI-provider credentials | environment only, presence-only management (SET/NOT SET) | unchanged from existing CredentialResolver |
| Extra accounts | `<BASE>_API_KEY_<SUFFIX>` env names, registry `acct_<provider>_extra_<N>` | no secrets stored, works with existing env mechanism |
| Router gate | optional `accountGate` on RouterIntegration, wired by CLI/`createPhase2SystemWithAccounts` only | default systems behave exactly as before |
| Pricing tiers | local / free / free_tier / trial / paid / unknown | only what providers officially document |
| Mock classification | always "unknown", never free | a mock is not a free model |

## Files (new)

- `src/core/credentialStore.ts` — SecretStore: Memory (non-persistent) + DPAPI (Windows).
- `src/core/identity.ts` — GoogleIdentityClient (PKCE, loopback, exchange, userinfo, refresh, revoke, login/logout/status).
- `src/core/pricing.ts` — honest tier classification + official facts.
- `src/core/accountManager.ts` — AiAccountManager + OFFICIAL_AUTH_FACTS + routerGate + registry sync.
- `tests/phase16_identity_accounts.test.ts` — 24 behavioral tests (injected fetch/loopback/secret stores).

## Files (modified)

- `src/core/router.ts` — optional `accountGate` in candidates + fallbacks (default off).
- `src/core/system.ts` — `createPhase2SystemWithAccounts(root, { accountGate, extraAccounts })`; base `createPhase2System` untouched.
- `src/providers/*/*Factory.ts` — optional `envName` + `account` params (backward compatible).
- `src/cli/index.ts` — `login`, `logout`, `identity`, `accounts` (list/register/disable/enable/unregister), `models --pricing`; phase2 CLI now builds with registered accounts + gate.
- `.gitignore` — `.ai-os/` (identity/accounts/secretstore live there).

## Exit gate questions (answered in report)

1. Env vars actually required
2. Google Login method
3. Supported providers
4. Auth methods per provider
5. Actually-free models
6. What was tested
7. What remains UNVERIFIED
8. Exact test count
9. Final verdict
