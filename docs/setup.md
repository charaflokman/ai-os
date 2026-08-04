# AI OS Setup Guide

Last updated: 2026-07-30

This setup guide is intentionally conservative. Phase 0 does not connect external accounts, create credentials, install unknown tools, or modify user-level agent configuration.

## Current State

- Workspace: `C:\Users\AmgSoft\Documents\ai`
- Repository state at inspection: not a Git repository.
- Phase 0 artifacts live in `docs/`.
- No provider accounts are connected.
- No API keys are stored.
- No dependencies are installed.

## Windows Quick Start

1. Open the project folder.
2. Double-click `Start-AI-OS.ps1`.

If Windows blocks script execution, run:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\Start-AI-OS.ps1
```

The startup script checks Node.js, npm, required project files, local directories, `.gitignore`, private registry, mock provider readiness, and obvious secret exposure.

## Local Development Baseline

Recommended before Phase 1 implementation:

- Initialize a Git repository after reviewing whether the account registry should keep or redact email identifiers.
- Add `.env` to Git ignore before any secrets are created.
- Choose implementation stack: TypeScript or Python.
- Add a small test runner before writing runtime code.
- Keep provider adapters mocked until policy and credentials are approved.

## Safe Environment Variables

Use `.env.example` for placeholder names only. Real `.env` values must stay local and out of Git.

Provider keys should be optional. AI OS should start without them and mark providers disabled until configured.

## External Component Setup

ECC:

- Do not run global sync or plugin install yet.
- If approved later, prefer selective project-local reuse of skills/rules over global configuration changes.

OpenHands:

- Do not deploy in Phase 1.
- Evaluate locally later with mocked provider credentials.

MCP:

- Do not enable a large MCP catalog.
- Add servers only after lifecycle review and user approval.

Playwright:

- Use as a test dependency only when frontend/browser verification is needed.
- Do not automate third-party account flows beyond user-supervised setup.

Langfuse:

- Start with local trace files.
- Add self-hosted Langfuse only after confirming deployment, license needs, and redaction.

OpenRouter or LiteLLM:

- Define gateway adapters, but do not connect until the user chooses a gateway strategy and approves keys.

## First Account Setup Flow

When the user approves a provider:

1. Re-check provider policy.
2. Present required scopes, costs, free-tier limits, and data handling.
3. Ask for approval.
4. Open official setup/OAuth page.
5. Stop for any CAPTCHA, 2FA, phone, identity, or payment step.
6. Store resulting credential only in the selected secret backend.
7. Create a quota snapshot.
8. Run a harmless test request only after approval.
