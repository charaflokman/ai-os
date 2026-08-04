# Reusable Component Evaluation

Last checked: 2026-07-30

This document evaluates components named in the brief before any installation or integration. Nothing here approves account creation, provider signup, credential storage, or production use.

## Local Workspace

The workspace at `C:\Users\AmgSoft\Documents\ai` was empty and was not a Git repository at the start of this Phase 0 pass. A shallow ECC checkout attempt timed out before any working tree files were downloaded, so ECC inspection used official GitHub API metadata and raw repository files instead. No dependencies were installed.

## ECC / Everything Claude Code

Source:

- https://github.com/affaan-m/ECC
- https://ecc.tools

Observed repository metadata:

- License: MIT.
- GitHub metadata on 2026-07-30: 236,157 stars, 35,923 forks, pushed 2026-07-29.
- Repository shape from GitHub tree: 4,615 paths; 67 agents claimed in docs, 281 canonical skills, 94 legacy command shims, hooks/rules/scripts/docs/adapters.
- Codex surfaces inspected: `.codex/AGENTS.md`, `.codex/config.toml`, `.codex/agents/explorer.toml`, `.codex/agents/reviewer.toml`, `.codex-plugin/plugin.json`, `docs/CODEX-NAVIGATION-GUIDE.md`, `docs/MCP-CONNECTOR-POLICY.md`, `docs/token-optimization.md`.

Evaluation:

| Criterion | Assessment |
|---|---|
| License | Good. MIT license for OSS repo. |
| Maintenance | Strong current activity. |
| Security | Useful security guidance and AgentShield concepts; hooks and MCP configs are executable surfaces and must be audited before use. |
| Compatibility | Strong inspiration for Codex, Claude Code, Cursor, OpenCode, Copilot, and related harnesses. |
| Usefulness | High as a design reference for skills, role prompts, guardrails, verification loops, and context controls. |
| Performance | Emphasizes plan/test/review/verify and constrained MCP/tool surfaces. |
| Token efficiency | Strong: skills-first, context budgeting, fewer default MCPs, compaction guidance. |
| Provider policy compatibility | Mixed: ECC is a harness layer; downstream provider use still depends on OpenAI, Anthropic, Google, GitHub, etc. |

Reuse recommendation:

- Reuse selectively, not wholesale.
- Adopt ECC's best ideas: skills-first surfaces, compact Codex role configs, explicit external action boundaries, security scanning concepts, token-budget discipline, and "MCP only when MCP beats CLI/API."
- Do not run ECC global sync or plugin install until the user approves integration, because it can modify user-level Codex configuration.

## OpenHands

Source:

- https://github.com/OpenHands/OpenHands
- https://docs.openhands.dev/overview/introduction
- https://docs.openhands.dev/enterprise

Observed repository metadata:

- License: MIT for core repo.
- GitHub metadata on 2026-07-30: 82,613 stars, 10,614 forks, pushed 2026-07-30.
- Repository shape from GitHub tree: `src`, `__tests__`, `tests`, `helm`, `electron`, `docs`, and examples.

Evaluation:

| Criterion | Assessment |
|---|---|
| License | Core is MIT. Enterprise/cloud surfaces may have separate terms. |
| Maintenance | Strong current activity. |
| Security | Good candidate for sandboxed coding-agent execution, but it is a large runtime and must be isolated. |
| Compatibility | Useful as a self-hosted control center, especially if AI OS needs a UI/execution environment. |
| Usefulness | High for later execution-plane evaluation; too heavy for Phase 1 core unless required. |
| Performance | Potentially heavier than a lightweight local orchestrator. |
| Token efficiency | Depends on workflow design; use as runtime only when its supervision/sandboxing value justifies overhead. |
| Provider policy compatibility | Depends on connected model, GitHub, Slack, browser, and cloud providers. |

Reuse recommendation:

- Keep as a Phase 2+ candidate, not a Phase 1 dependency.
- Evaluate with mocked providers and a local sandbox before connecting credentials.

## MCP

Source:

- https://modelcontextprotocol.io/docs/getting-started/intro
- https://github.com/modelcontextprotocol/modelcontextprotocol

Observed repository metadata:

- GitHub metadata on 2026-07-30: 8,780 stars, 1,680 forks, pushed 2026-07-30.
- Search and repo docs identify MCP as an open standard for connecting AI apps to tools, data, and workflows.

Evaluation:

| Criterion | Assessment |
|---|---|
| License | Repository metadata is ambiguous in API (`NOASSERTION`), but README/docs indicate MIT. Verify exact license file before vendoring. |
| Maintenance | Active. |
| Security | High-risk surface because tool schemas can expose actions and secrets. Needs allowlists and least privilege. |
| Compatibility | Strong ecosystem standard. |
| Usefulness | High for stateful tools, auth handshakes, browser/debug sessions, and structured external systems. |
| Performance | Tool schema overhead can be significant. |
| Token efficiency | Use few default MCP servers; prefer CLI/API for stateless calls. |
| Provider policy compatibility | Each MCP server inherits the policy constraints of the connected provider. |

Reuse recommendation:

- Adopt MCP as an integration standard, with zero or one default server in Phase 1.
- Require lifecycle gates before adding any MCP server.

## Playwright / Playwright MCP

Source:

- https://playwright.dev/
- https://github.com/microsoft/playwright
- https://github.com/microsoft/playwright-mcp

Observed repository metadata:

- License: Apache-2.0.
- GitHub metadata on 2026-07-30: 93,719 stars, 6,179 forks, pushed 2026-07-30.

Evaluation:

| Criterion | Assessment |
|---|---|
| License | Strong. Apache-2.0. |
| Maintenance | Very strong. |
| Security | Good for owned/local apps; risky against third-party services without policy review. |
| Compatibility | Excellent for browser testing and visual verification. |
| Usefulness | High for app testing, screenshots, and verifying generated frontend experiences. |
| Performance | CLI/library is often cheaper than MCP for scripted tests. |
| Token efficiency | Prefer deterministic tests and traces over step-by-step browser narration. |
| Provider policy compatibility | Depends on target site. No CAPTCHA/anti-abuse bypass. |

Reuse recommendation:

- Use Playwright library/CLI for testing.
- Use Playwright MCP only for interactive browser sessions where it beats deterministic scripts.

## Langfuse / OpenTelemetry

Source:

- https://langfuse.com/self-hosting
- https://langfuse.com/handbook/chapters/open-source
- https://github.com/langfuse/langfuse
- https://opentelemetry.io/

Observed repository metadata:

- GitHub metadata on 2026-07-30: 32,182 stars, 3,449 forks, pushed 2026-07-30.
- Langfuse docs indicate self-hosting support and an open-core model: core observability/evals/prompt management are MIT-licensed, while some enterprise modules require commercial licensing.

Evaluation:

| Criterion | Assessment |
|---|---|
| License | Core appears suitable; enterprise features require a license. Verify exact license files before vendoring. |
| Maintenance | Strong. |
| Security | Needs aggressive redaction. Traces can leak prompts, files, credentials, and email content. |
| Compatibility | Strong integrations with OpenTelemetry, OpenAI SDK, LangChain, LiteLLM, and others. |
| Usefulness | High for trace observability, evaluation, metrics, prompt/version tracking. |
| Performance | Adds storage and telemetry overhead; sample or redact for low-value traces. |
| Token efficiency | Trace-based evaluation can reduce repeated expensive reruns. |
| Provider policy compatibility | Cloud use depends on Langfuse Cloud terms; self-host preferred for sensitive work. |

Reuse recommendation:

- Phase 1 should emit OpenTelemetry-shaped local traces.
- Add self-hosted Langfuse behind a configuration flag after security review.

## OpenRouter / LiteLLM Gateway

OpenRouter source:

- https://openrouter.ai/terms
- https://openrouter.ai/docs/api_reference/limits
- https://openrouter.ai/docs/api_reference/authentication

LiteLLM source:

- https://github.com/BerriAI/litellm

Observed metadata:

- OpenRouter is hosted and policy-heavy; it explicitly prohibits creating multiple accounts to bypass limits.
- LiteLLM GitHub metadata on 2026-07-30: 55,116 stars, 10,204 forks, pushed 2026-07-30.

Evaluation:

| Criterion | OpenRouter | LiteLLM |
|---|---|---|
| License | Hosted service terms | Repository license needs exact verification before vendoring |
| Maintenance | Active hosted product | Very active repository |
| Security | Requires trust in gateway and upstream provider routing | Self-host can keep routing metadata internal |
| Compatibility | Broad OpenAI-compatible gateway | Broad provider gateway, proxy, logging, budgets |
| Usefulness | Fastest way to access many providers | Stronger control for self-hosted AI OS |
| Performance | Provider routing/fallback can improve reliability | Self-host adds ops burden but can reduce policy/data risk |
| Token efficiency | Supports routing/fallbacks; must avoid hidden retries in sensitive/costly work | Can centralize spend and model routing |
| Provider policy compatibility | Must obey OpenRouter terms and every upstream model term | Must obey every upstream provider term |

Reuse recommendation:

- In Phase 1, define a gateway abstraction.
- Support direct-provider adapters first.
- Evaluate OpenRouter as an optional hosted gateway for non-sensitive work.
- Evaluate LiteLLM as a self-hosted gateway candidate after license/security review.

## GitHub CLI/API

Source:

- https://docs.github.com/rest
- https://cli.github.com/

Evaluation:

| Criterion | Assessment |
|---|---|
| License | GitHub CLI is MIT; GitHub service terms govern API use. |
| Maintenance | Strong. |
| Security | Use fine-grained PATs or GitHub Apps; avoid broad tokens. |
| Compatibility | Excellent for repository inspection and automation. |
| Usefulness | High for Tool Discovery and GitHub Scout. |
| Performance | Good with caching and conditional requests. |
| Token efficiency | CLI/API output can be filtered deterministically before agent review. |
| Provider policy compatibility | Must not share tokens or exceed rate limits. |

Reuse recommendation:

- Prefer `gh` CLI/API over GitHub MCP for stateless operations.
- Use GitHub App only after the user approves permissions.

