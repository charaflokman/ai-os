# AI OS Resource and Quota Model

Last updated: 2026-07-30

AI OS optimizes the configuration for the current task, not the model name. Provider policy is a hard constraint before cost, latency, or quality.

## Resource Decision Inputs

For every workflow node, the Resource Economist receives:

- Task type.
- Difficulty profile.
- Required context size.
- Required tools.
- Required output format.
- Sensitivity level.
- Deadline and latency preference.
- Quality target.
- Provider policy status.
- Current quotas, credits, spend caps, and reset times.
- Historical reliability and evaluation scores.

## Difficulty Profile

```json
{
  "reasoning_complexity": "low|medium|high",
  "coding_complexity": "low|medium|high",
  "research_complexity": "low|medium|high",
  "context_requirements": "small|medium|large",
  "tool_complexity": "none|simple|multi_tool|stateful",
  "uncertainty": "low|medium|high",
  "risk": "low|medium|high",
  "expected_input_tokens": 0,
  "expected_output_tokens": 0,
  "expected_tool_calls": 0
}
```

## Configuration Score

A configuration is:

```text
Model
+ Agent
+ Skill
+ Prompt
+ Tools
+ Context Strategy
+ Workflow
+ Verification
```

Hard filters:

1. Provider/account policy is not `PROHIBITED`.
2. `UNKNOWN` policy is disabled unless human approval is recorded.
3. Required tool permissions are available.
4. Quota is likely sufficient.
5. Sensitivity requirements match provider/data-retention settings.

Soft score:

```text
score =
  quality_weight * expected_quality
- token_weight * estimated_tokens
- latency_weight * estimated_latency
- tool_weight * estimated_tool_calls
- cost_weight * estimated_cost
- risk_weight * operational_risk
- retry_weight * expected_failure_retry_cost
```

## Token Accounting

Track:

```text
Task tokens
+ Planning tokens
+ Routing tokens
+ Agent communication tokens
+ Evaluation tokens
+ Optimization tokens
```

System Overhead Ratio:

```text
AI OS internal tokens / user task tokens
```

Targets:

- Simple tasks: overhead under 20%.
- Normal coding/research tasks: overhead under 35%.
- High-risk/production/research-grade tasks: overhead may exceed 35% only when verification value is explicit.

## Quota Snapshot Fields

Track per provider/account/project/key:

- Available models.
- Quota.
- Reset time.
- RPM.
- TPM.
- RPD.
- Batch limits if applicable.
- Credits and spend caps.
- Actual usage.
- Estimated remaining capacity.
- Last policy verification.
- Confidence level.

## Forecasting

The Quota Forecast Agent predicts:

- Whether the resource can complete the current task.
- Whether using it now risks exhausting capacity for higher-priority future work.
- Expected exhaustion time.
- Reset windows.
- Recommended throttling/backoff.

## Routing Rules

- Prefer cheap/reliable models for low-risk classification, summarization, extraction, and formatting.
- Use stronger models for architecture, ambiguous debugging, high-risk reasoning, and final synthesis.
- Prefer local/deterministic tools over model calls for parsing, counting, diffing, linting, testing, and schema validation.
- Prefer direct provider APIs for sensitive work unless the gateway offers explicit user-approved privacy controls.
- Avoid hidden retries on expensive or sensitive nodes unless the workflow plan authorizes them.

## Provider Failure Handling

- On 429: honor retry headers when present, back off, and update quota state.
- On 402/credit exhaustion: stop using that key/account and request user action if no legal alternative exists.
- On policy uncertainty: stop and ask for approval or choose a known-compliant route.
- On model degradation: route to an approved fallback and record the incident.

