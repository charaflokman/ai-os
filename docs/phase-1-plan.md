# Phase 1 Implementation Plan

Last updated: 2026-07-30

This plan begins only after user confirmation.

## Recommended Phase 1 Shape

Build a local-first AI OS core with mocked providers. The goal is to prove orchestration, policy enforcement, state recovery, quota accounting, trace redaction, and reporting before any real account is connected.

## Work Packages

### 1. Scaffold

Deliverables:

- Project runtime skeleton.
- Test runner.
- Lint/format/type/schema validation.
- `.env` ignored and `.env.example` placeholders.

Acceptance:

- Tests run with no provider credentials.
- No external network is required for default test suite.

### 2. Schemas

Deliverables:

- Provider policy schema.
- Account resource schema.
- Mission Brief schema.
- Workflow DAG schema.
- Quota snapshot schema.
- Trace schema.
- Approval request schema.
- Result report schema.

Acceptance:

- Valid examples pass.
- Invalid policy statuses, secret-bearing traces, and malformed DAGs fail.

### 3. Policy and Registry

Deliverables:

- Provider Policy Registry.
- Account & Provider Pool Manager.
- Policy gate function: `canUseResource(task, resource, action)`.

Acceptance:

- `PROHIBITED` blocks.
- `UNKNOWN` blocks unless human approval exists.
- Multiple-account quota accumulation is blocked.

### 4. Mission Intake

Deliverables:

- Adaptive interview prompt/workflow.
- Mission Brief generator.
- Missing-information detector.

Acceptance:

- Short/simple requests ask few questions.
- Ambiguous/high-risk requests ask targeted questions.
- Mission Brief is structured and testable.

### 5. Difficulty, Resource, and Routing

Deliverables:

- Difficulty rubric.
- Token/tool/latency/quota estimator.
- Model Router interface.
- Mock model/provider catalog.

Acceptance:

- Easy tasks route to cheaper mocked configs.
- High-risk tasks route to stronger verified configs.
- Policy restrictions override quality/cost scores.

### 6. Orchestrator and Recovery

Deliverables:

- DAG executor.
- Node status transitions.
- Checkpoints.
- Retry and resume logic.

Acceptance:

- Interrupted task resumes from checkpoint.
- Failed node retries according to plan.
- Verification nodes run before final report.

### 7. Observability and Reporting

Deliverables:

- Local trace writer.
- Secret redaction.
- Results Reporter.

Acceptance:

- Traces include task, agent, model, prompt/skill version, tools, tokens, latency, result, errors, retries, and configuration.
- Secrets are redacted.
- Final report includes objective, result, work completed, agents, models, tools, token estimate, quota impact, failures, retries, quality, remaining issues, and recommendations.

## Suggested First Milestone

Implement packages 1-3 first. They create the safety shell that all later agents must obey.

