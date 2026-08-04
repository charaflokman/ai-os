# Account and Provider Registry

Last updated: 2026-07-30

This is a bootstrap registry. It is not an approval to use any account. Credentials, passwords, OAuth tokens, recovery codes, and API keys must not be stored here.

## Registry Rules

- Every provider/account has a policy status: `ALLOWED`, `RESTRICTED`, `PROHIBITED`, or `UNKNOWN`.
- `UNKNOWN` resources are disabled by default.
- Multiple accounts must not be used to accumulate free quota unless official provider policy explicitly allows it.
- User approval is required before account setup, OAuth connection, API key creation, billing enablement, or external writes.
- Account identifiers may be sensitive; before this project is committed to Git, move private identifiers to an encrypted local registry or replace them with opaque aliases.

## User-Provided Account Candidates

Personal account identifiers have been moved out of committed documentation and into the ignored local registry:

```text
private/accounts.local.json
```

Those entries are identity candidates only. They are not approved AI provider quota pools, and all are disabled until policy review and human approval are complete.

| Local resource ID | Provider family | Account identifier location | Authentication method | Policy status | Permitted current use | Prohibited current use | Last policy verification |
|---|---|---|---|---|---|---|---|
| `acct_google_001` | Google | Private local registry | OAuth/manual setup only | `UNKNOWN` | Human-approved Google OAuth flows; possible Gmail digest after scope review | Free quota accumulation; automated signup; verification bypass | 2026-07-30 |
| `acct_google_002` | Google | Private local registry | OAuth/manual setup only | `UNKNOWN` | Human-approved Google OAuth flows; possible Gmail digest after scope review | Free quota accumulation; automated signup; verification bypass | 2026-07-30 |
| `acct_google_003` | Google | Private local registry | OAuth/manual setup only | `UNKNOWN` | Human-approved Google OAuth flows; possible Gmail digest after scope review | Free quota accumulation; automated signup; verification bypass | 2026-07-30 |
| `acct_google_004` | Google | Private local registry | OAuth/manual setup only | `UNKNOWN` | Human-approved Google OAuth flows; possible Gmail digest after scope review | Free quota accumulation; automated signup; verification bypass | 2026-07-30 |

## Provider Resource Placeholders

| Provider | Resource ID | Authentication method | Policy status | Available models | Quota | RPM | TPM | RPD | Usage | Remaining capacity | Reset time | Enabled |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| OpenAI | `provider_openai_default` | API key in secret backend | `RESTRICTED` | Unknown until configured | Unknown | Unknown | Unknown | Unknown | 0 | Unknown | Unknown | false |
| Anthropic | `provider_anthropic_default` | Console API key in secret backend | `RESTRICTED` | Unknown until configured | Unknown | Unknown | Unknown | Unknown | 0 | Unknown | Unknown | false |
| Google Gemini | `provider_google_gemini_default` | Google AI Studio/Cloud key or OAuth | `UNKNOWN` | Unknown until configured | Unknown | Unknown | Unknown | Unknown | 0 | Unknown | Unknown | false |
| OpenRouter | `provider_openrouter_default` | Bearer API key in secret backend | `RESTRICTED` | Dynamic model catalog | Unknown | Unknown | Unknown | Unknown | 0 | Unknown | Unknown | false |
| GitHub | `provider_github_default` | GitHub App or fine-grained PAT | `RESTRICTED` | N/A | API rate limit | Unknown | N/A | N/A | 0 | Unknown | Unknown | false |
| Langfuse self-host | `provider_langfuse_self_host` | Public/secret trace keys in secret backend | `ALLOWED` subject to license | N/A | Local infrastructure | N/A | N/A | N/A | 0 | Local | N/A | false |

## Required Before Enabling Any Resource

1. Re-check current official policy URLs.
2. Record exact account/project/organization ownership.
3. Confirm intended use.
4. Confirm billing/free-tier constraints.
5. Confirm credential storage backend.
6. Confirm scopes/permissions.
7. Create quota snapshot.
8. Obtain human approval.
