# AI OS Testing Strategy

Last updated: 2026-07-30

Every component must have tests, but Phase 1 should start with a focused harness and mocked providers. Tests must not consume real free-tier quota unless explicitly approved.

## Test Layers

| Layer | Purpose |
|---|---|
| Unit tests | Validate policy checks, quota math, routing scores, schema validation, and redaction. |
| Integration tests | Verify workflow DAG execution, state recovery, trace writing, and mocked provider adapters. |
| E2E tests | Exercise mission intake -> plan -> mocked execution -> evaluation -> result report. |
| Security tests | Confirm secrets are not written to logs, traces, artifacts, screenshots, or prompts. |
| Policy tests | Ensure `PROHIBITED` and `UNKNOWN` provider states block usage unless approval exists. |
| Regression tests | Prevent routing and prompt changes from improving one task type while degrading another. |

## Required Scenarios

- Normal task.
- Difficult task.
- Failed task with retry.
- Interrupted task with resume.
- Quota exhaustion.
- Provider failure.
- Model failure.
- Tool failure.
- Invalid credential reference.
- Policy restriction.
- Human approval required.
- Background task priority.
- Regression guard failure.
- Sensitive-data redaction.
- Email digest with mocked Gmail API.

## Mock Provider Rules

- All provider adapters must support a mocked transport.
- CI/default tests must use mocks.
- Real provider calls require an explicit opt-in flag and human approval.
- Test fixtures must not include real prompts, emails, API keys, passwords, cookies, or tokens.

## Phase 1 Acceptance Gates

- Schemas validate for Mission Brief, Provider Policy, Account Resource, Workflow Plan, Trace, Evaluation, Failure, and Result Report.
- Policy engine blocks prohibited and unknown resources.
- Resource Economist can choose between mocked configurations.
- Model Router produces a deterministic rationale.
- State can resume from a checkpoint.
- Trace redaction catches common secret patterns.
- Results Reporter produces the required report fields.

## Verification Commands

Exact commands depend on the implementation stack selected in Phase 1. Before runtime code begins, add:

- One command for unit tests.
- One command for lint/format.
- One command for type checking or schema validation.
- One command for security/secret scanning.

