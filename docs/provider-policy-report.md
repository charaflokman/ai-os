# AI OS Provider Policy Report

Last checked: 2026-07-30

This report is a Phase 0 compliance baseline, not legal advice. AI OS must re-check these policies before connecting an account, creating credentials, using a free tier, enabling browser automation against a provider site, or changing a routing rule.

Status meanings:

- `ALLOWED`: official policy clearly permits the use under stated conditions.
- `RESTRICTED`: official policy permits only some cases, or requires specific controls.
- `PROHIBITED`: official policy clearly forbids the use.
- `UNKNOWN`: no clear official permission was found. AI OS must treat this as disabled until human review.

Global rule: AI OS must never use multiple accounts, API keys, projects, proxies, sessions, browsers, or identities to bypass rate limits, quota limits, geographic restrictions, account restrictions, CAPTCHA, 2FA, phone checks, identity verification, or provider abuse-detection systems.

## Provider Summary

| Provider | Multiple accounts | Multiple accounts for free quota accumulation | API automation | Browser automation | Account switching | API key usage | Free tier restrictions | Last checked |
|---|---|---|---|---|---|---|---|---|
| OpenAI | `RESTRICTED` | `PROHIBITED` | `ALLOWED` through official APIs and terms | `UNKNOWN` for web UI; use API instead | `RESTRICTED` | `RESTRICTED`; do not share, sell, transfer, or commit keys | `RESTRICTED`; usage tiers and credits apply | 2026-07-30 |
| Anthropic | `RESTRICTED` | `PROHIBITED` for subscription/OAuth quota pooling | `ALLOWED` through Console API keys | `UNKNOWN` for web UI; Claude Code OAuth is for ordinary individual/native use | `RESTRICTED` | `RESTRICTED`; use Console/API keys for products and agents | `RESTRICTED`; limits are organization/workspace based | 2026-07-30 |
| Google Gemini API / AI Studio | `UNKNOWN` | `UNKNOWN`; disabled unless a policy review approves | `ALLOWED` through Gemini API under Google terms | `RESTRICTED`; do not automate anti-abuse or verification flows | `RESTRICTED` | `RESTRICTED`; use keys/OAuth only for approved projects | `RESTRICTED`; unpaid services have additional data and quota limits | 2026-07-30 |
| Google Gmail / Google APIs | `UNKNOWN` | `UNKNOWN`; not a compute quota source | `ALLOWED` with OAuth scopes and Google API Services User Data Policy | `RESTRICTED`; use OAuth/API, not mailbox scraping | `RESTRICTED` | `RESTRICTED`; OAuth preferred for user data | `RESTRICTED`; sensitive/restricted scopes require verification | 2026-07-30 |
| OpenRouter | `PROHIBITED` for a single user creating multiple accounts | `PROHIBITED` | `ALLOWED` through bearer-token API | `RESTRICTED`; ToS bars automated scraping/copying of the site/service | `PROHIBITED` if used to evade limits | `RESTRICTED`; use per-key credit limits, protect keys | `RESTRICTED`; free-model and DDoS limits apply | 2026-07-30 |
| GitHub | `RESTRICTED`; one free personal account per person, machine accounts allowed when appropriate | `PROHIBITED` | `ALLOWED` through API/CLI within limits | `RESTRICTED`; prefer API, do not scrape or spam | `RESTRICTED` | `RESTRICTED`; do not share tokens to exceed limits | `RESTRICTED`; public and authenticated rate limits apply | 2026-07-30 |
| Langfuse Cloud | `UNKNOWN` | `UNKNOWN`; not a model quota source | `ALLOWED` if using official APIs and terms | `UNKNOWN`; prefer API | `UNKNOWN` | `RESTRICTED`; never log secrets in traces | `RESTRICTED`; cloud plan terms apply | 2026-07-30 |
| Langfuse self-host | `ALLOWED` subject to license | `N/A` | `ALLOWED` locally | `N/A` | `N/A` | `RESTRICTED`; store trace keys as secrets | `N/A` | 2026-07-30 |
| OpenHands OSS | `ALLOWED` subject to MIT/core license | `N/A` | `ALLOWED` locally/self-hosted | `N/A` | `N/A` | `RESTRICTED` for connected providers | `N/A` | 2026-07-30 |
| OpenHands Cloud / Enterprise | `UNKNOWN` | `UNKNOWN` | `RESTRICTED` by Cloud/Enterprise license and connected-provider policies | `UNKNOWN` | `UNKNOWN` | `RESTRICTED` | `RESTRICTED`; enterprise/self-hosted cloud trial terms may apply | 2026-07-30 |
| Microsoft Playwright library | `N/A` | `N/A` | `ALLOWED` as Apache-2.0 OSS library | `ALLOWED` for owned/authorized sites; target site policies still govern | `N/A` | `N/A` | `N/A` | 2026-07-30 |
| Microsoft Playwright Testing / Azure | `UNKNOWN` | `UNKNOWN` | `RESTRICTED` by Azure terms and subscription | `RESTRICTED` by Azure and target-site terms | `UNKNOWN` | `RESTRICTED` | `RESTRICTED`; Azure plan/preview terms apply | 2026-07-30 |

## OpenAI

Official policy URLs:

- https://openai.com/policies/services-agreement/
- https://openai.com/policies/usage-policies/
- https://openai.com/policies/service-terms/
- https://openai.com/policies/service-credit-terms/
- https://developers.openai.com/api/docs/guides/rate-limits

Findings:

- OpenAI's Services Agreement governs APIs for businesses/developers.
- The agreement allows API integration into customer applications, but requires accurate account information and single-user end-user accounts.
- Restrictions include not buying, selling, or transferring API keys; not circumventing rate limits, restrictions, protective measures, safety mitigations, or Usage Limits.
- OpenAI rate limits are organization/project/model dependent; usage tiers and account limit pages are the source of live values.
- Service credits are non-transferable and expire according to the credit terms.

AI OS policy decision:

- Use OpenAI only through official APIs and official SDKs.
- Do not use multiple OpenAI accounts, projects, or keys to accumulate free quota or bypass limits.
- Store keys only through the secrets abstraction.
- Browser automation against ChatGPT/OpenAI web surfaces remains `UNKNOWN` and disabled by default for AI OS runtime work; prefer API or official Codex capabilities.

## Anthropic

Official policy URLs:

- https://www.anthropic.com/legal/commercial-terms
- https://www.anthropic.com/legal/consumer-terms
- https://www.anthropic.com/legal/aup
- https://docs.anthropic.com/en/api/rate-limits
- https://docs.anthropic.com/en/docs/claude-code/legal-and-compliance
- https://docs.anthropic.com/en/docs/claude-code/sdk
- https://support.anthropic.com/en/articles/9876003-i-subscribe-to-a-paid-claude-ai-plan-why-do-i-have-to-pay-separately-for-api-usage-on-console

Findings:

- Commercial terms govern API keys and commercial/developer use.
- Consumer subscriptions and Console/API usage are separate products.
- Claude Code can authenticate with OAuth or API keys, but OAuth for Free/Pro/Max/Team/Enterprise is for ordinary native Anthropic app use.
- Anthropic states that developers building products or services, including Agent SDK use, should use API key authentication and must not route third-party users through Free/Pro/Max credentials unless approved.
- API limits are organization/workspace based and designed to prevent misuse and manage capacity.
- The Usage Policy applies to users submitting inputs, including via resellers or passthrough access, and policy violations may lead to throttling, suspension, or termination.

AI OS policy decision:

- Use Anthropic for AI OS through Console API keys or approved cloud-provider routes.
- Do not pool consumer subscription/OAuth accounts for autonomous agents or third-party product traffic.
- Do not use multiple Anthropic accounts to accumulate quota.
- If Claude Code is used interactively by the user, keep it separate from AI OS provider routing unless Anthropic's current docs explicitly permit the intended use.

## Google Gemini API / AI Studio

Official policy URLs:

- https://ai.google.dev/gemini-api/terms
- https://ai.google.dev/gemini-api/docs/rate-limits
- https://ai.google.dev/gemini-api/docs/oauth
- https://policies.google.com/terms
- https://cloud.google.com/terms

Findings:

- Gemini API Additional Terms define unpaid quota and direct AI Studio interactions as unpaid services.
- Google warns not to submit sensitive, confidential, or personal information to unpaid services.
- Gemini rate limits exist to maintain fair usage, protect against abuse, and maintain system performance.
- Limits vary by model, tier, RPM, TPM, RPD, batch queue, and spend-based constraints; live active limits should be checked in AI Studio or Google Cloud.

AI OS policy decision:

- Use Gemini only through official API keys/OAuth configured by the user.
- Do not assume that several Gmail accounts can be used to multiply Gemini free quota.
- Policy status for multiple accounts for free quota accumulation is `UNKNOWN`; AI OS must not use this pattern.
- Do not automate Google signup, CAPTCHA, phone verification, anti-abuse checks, or account recovery.

## Google Gmail / Google APIs

Official policy URLs:

- https://developers.google.com/terms
- https://developers.google.com/terms/api-services-user-data-policy
- https://developers.google.com/workspace/gmail/api/auth/scopes
- https://developers.google.com/workspace/gmail/api/reference/quota
- https://policies.google.com/terms

Findings:

- Google API Services User Data Policy governs use of Google user data.
- Gmail scopes can be sensitive or restricted and may require OAuth app verification and additional review.
- Apps should request the narrowest scopes possible and accurately disclose data use.
- Gmail user data must not be stored or shared unnecessarily.

AI OS policy decision:

- Daily Email Intelligence must use OAuth and the narrowest scopes needed.
- It must read only mail the user authorizes.
- It must not send, delete, archive, label, or modify messages without explicit approval.
- Email content should be summarized into task artifacts; raw content should not be retained unless the user asks and storage is justified.

## OpenRouter

Official policy URLs:

- https://openrouter.ai/terms
- https://openrouter.ai/privacy
- https://openrouter.ai/docs/api_reference/limits
- https://openrouter.ai/docs/api_reference/authentication
- https://openrouter.ai/docs/guides/routing/provider-selection
- https://openrouter.ai/docs/guides/privacy/data-collection

Findings:

- OpenRouter is an aggregator for third-party model provider APIs.
- Users must comply with OpenRouter terms and every applicable model/provider term.
- OpenRouter explicitly prohibits a single user from creating multiple accounts to bypass or circumvent use limits or for any other reason.
- OpenRouter documentation says making additional accounts or API keys will not affect rate limits because capacity is governed globally.
- OpenRouter keys can have per-key credit limits and should never be committed.
- Prompt/chat logging changes data rights and should remain disabled unless explicitly approved.
- Some upstream providers may store/train on data according to model terms; routing decisions must account for provider terms, not just OpenRouter settings.

AI OS policy decision:

- OpenRouter may be useful as a model gateway if the user accepts the hosted-gateway trust model.
- AI OS must not create or rotate multiple OpenRouter accounts for quota.
- Enable zero-data-retention routing for sensitive tasks when available, and otherwise avoid sending sensitive data through OpenRouter.
- Use per-key spend caps and `GET /api/v1/key` for quota checks.

## GitHub

Official policy URLs:

- https://docs.github.com/site-policy/github-terms/github-terms-of-service
- https://docs.github.com/en/site-policy/acceptable-use-policies/github-acceptable-use-policies
- https://docs.github.com/rest/using-the-rest-api/rate-limits-for-the-rest-api
- https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/creating-a-personal-access-token

Findings:

- GitHub permits one free personal account per person; machine accounts are a separate pattern when appropriate.
- GitHub API abuse or excessive requests may lead to temporary or permanent API suspension.
- GitHub prohibits sharing API tokens to exceed rate limitations.
- Authenticated REST API calls commonly use the authenticated user's combined rate limit; GitHub Apps can have installation-specific limits.

AI OS policy decision:

- Use GitHub via `gh`, official REST/GraphQL APIs, or GitHub Apps when needed.
- Prefer GitHub App or fine-grained PAT scopes over broad personal tokens.
- Do not use multiple GitHub accounts or tokens to evade rate limits.
- Tool Discovery and Web/GitHub Scout must cache results and back off on 403/429/secondary-rate-limit signals.

## Langfuse

Official policy URLs:

- https://langfuse.com/self-hosting
- https://langfuse.com/handbook/chapters/open-source
- https://github.com/langfuse/langfuse
- https://langfuse.com/security
- https://langfuse.com/privacy
- https://langfuse.com/terms

Findings:

- Langfuse is an open-source LLM engineering/observability platform with self-hosting support.
- The Langfuse handbook states core capabilities such as tracing, evaluations, prompt management, experiments, annotations, playground, and dashboards are MIT-licensed without usage limits, while enterprise modules such as SCIM, audit logging, and data retention policies require commercial licensing.
- Observability can easily leak sensitive prompts, credentials, emails, or code if trace redaction is not enforced.

AI OS policy decision:

- Prefer self-hosted Langfuse or OpenTelemetry-first tracing for Phase 1.
- Treat Langfuse Cloud as `UNKNOWN` until its current cloud terms and data processing requirements are accepted by the user.
- Do not record secrets, auth codes, passwords, private emails, full prompts for sensitive tasks, or provider tokens.

## OpenHands

Official policy URLs:

- https://docs.openhands.dev/overview/introduction
- https://github.com/OpenHands/OpenHands
- https://github.com/OpenHands/OpenHands/blob/main/LICENSE
- https://docs.openhands.dev/enterprise

Findings:

- OpenHands core is MIT-licensed and highly maintained.
- Official docs describe OpenHands as a self-hosted developer control center for coding agents and automations.
- OpenHands Enterprise / Cloud surfaces may use different licensing and terms; the enterprise/self-hosted cloud offering should not be treated as the same as the MIT OSS repository.

AI OS policy decision:

- OpenHands OSS is a candidate execution-plane component for later evaluation.
- Do not adopt OpenHands Cloud or Enterprise without explicit license and policy review.
- Connected resources inside OpenHands, such as GitHub, Slack, or model APIs, must still obey their own provider policies.

## MCP

Official policy URLs:

- https://modelcontextprotocol.io/docs/getting-started/intro
- https://github.com/modelcontextprotocol/modelcontextprotocol
- https://modelcontextprotocol.io/specification/

Findings:

- MCP is an open protocol/standard for connecting AI applications to tools and data sources.
- MCP itself is not a quota provider, but MCP servers can expose powerful external actions and secrets.

AI OS policy decision:

- Use MCP where it is the right primitive: stateful tools, auth handshakes, structured browsing, or sessionful integrations.
- Do not enable large MCP catalogs by default; every tool schema consumes context.
- Each MCP server must pass security, license, policy, sandbox, and benchmark review before installation.

## Playwright / Browser Automation

Official policy URLs:

- https://playwright.dev/
- https://github.com/microsoft/playwright
- https://github.com/microsoft/playwright-mcp
- https://azure.microsoft.com/en-us/products/playwright-testing

Findings:

- Playwright is an Apache-2.0 Microsoft framework for web testing and automation across Chromium, Firefox, and WebKit.
- Playwright can be appropriate for owned/authorized sites, local app testing, visual verification, and reproducible browser flows.
- Browser automation against third-party services is governed by each target service's terms and anti-abuse systems.

AI OS policy decision:

- Use Playwright CLI/library for testing and local verification.
- Use Playwright MCP only when a sessionful browser tool is clearly better than CLI/API access.
- Do not use Playwright to bypass CAPTCHA, login protections, anti-bot systems, rate limits, geo restrictions, or account restrictions.

