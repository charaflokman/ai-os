# AI OS Security Model

Last updated: 2026-07-30

Security is a control plane, not a final checklist. AI OS must evaluate security before tools, credentials, provider accounts, external actions, and runtime changes are used.

## Non-Negotiable Rules

- Never store passwords, auth codes, API keys, OAuth refresh tokens, session cookies, or private keys in source code, prompts, logs, traces, screenshots, markdown reports, or agent messages.
- Never bypass CAPTCHA, 2FA, phone verification, identity verification, anti-bot systems, rate limits, geographic restrictions, or account restrictions.
- Never use multiple accounts to accumulate free quota unless official provider policy explicitly permits that exact use case.
- Never install untrusted tools automatically.
- Never perform sensitive, irreversible, destructive, paid, credential-changing, publishing, sending, deleting, merging, deploying, or third-party write actions without human approval.

## Secrets Abstraction

Credential records contain only references:

- `secret_backend`: environment, OS keychain, local encrypted store, cloud secret manager.
- `secret_name`: environment variable or keychain item name.
- `scope_summary`: what the credential can access.
- `rotation_metadata`: created/rotated timestamps, never the secret value.

Phase 1 default:

- Environment variables for local development.
- `.env.example` with placeholders only.
- `.env` must be ignored if a Git repository is initialized.

## Approval Policy

Low-risk reversible local actions may run autonomously. Approval is required for:

- Creating or connecting external accounts.
- OAuth authorization.
- API key creation, deletion, rotation, or storage.
- Paid usage, enabling billing, auto-recharge, or subscription changes.
- Sending email or messages.
- Modifying, deleting, publishing, pushing, merging, deploying, or changing third-party resources.
- Running new untrusted tools or MCP servers.
- Browser automation against a third-party service when policy is unclear.
- Any action with policy status `UNKNOWN`.

## Tool Lifecycle Gate

Every new tool must pass:

```text
Discovery
-> Security Check
-> License Check
-> Policy Check
-> Sandbox
-> Benchmark
-> Comparison
-> Recommendation
-> Human Approval
-> Installation
```

Minimum security checks:

- License file and dependency licenses.
- Maintainer activity and issue health.
- Known vulnerabilities.
- Install scripts and postinstall behavior.
- Network behavior.
- Permission model.
- Secret handling.
- Data retention and telemetry.
- Prompt-injection exposure.

## MCP Security

MCP servers can expose privileged actions and secrets. AI OS should:

- Keep default MCP servers near zero.
- Use allowlists and least-privilege scopes.
- Disable tools not needed for the current task.
- Prefer CLI/API wrappers for stateless calls.
- Require explicit approval for write-capable MCP servers.
- Log tool calls without secret values.

## Browser Automation Security

Allowed:

- Testing owned/local applications.
- Visual verification.
- User-supervised login flows.
- Official provider setup pages where the user performs human verification.

Forbidden:

- CAPTCHA solving or bypass.
- 2FA or phone verification bypass.
- Anti-bot evasion.
- Credential stuffing.
- Scraping where the target site's terms prohibit it.
- Automated account creation without explicit provider permission.

## Observability Redaction

Traces may contain sensitive data. The Trace Agent must redact:

- API keys and bearer tokens.
- Passwords and auth codes.
- OAuth tokens and session cookies.
- Private emails and attachments unless approved.
- Secret environment variable values.
- Payment data.
- Personal identifiers when not needed for debugging.

For confidential tasks, trace metadata is preferred over full prompt/output capture.

## Email Intelligence Safety

Daily Email Intelligence must:

- Use official OAuth/API mechanisms.
- Request only necessary scopes.
- Read only authorized mail.
- Avoid storing raw email unless approved.
- Never send, delete, archive, label, forward, or reply without approval.
- Produce digest artifacts with minimal necessary content.

## Supply Chain Controls

- Pin dependencies after selection.
- Generate lockfiles.
- Run dependency audit tooling before release.
- Review install scripts.
- Prefer self-hosted or local components for sensitive data.
- Keep external service credentials in separate least-privilege projects/accounts.

