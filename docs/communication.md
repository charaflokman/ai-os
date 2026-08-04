# AI OS Communication Protocol

Last updated: 2026-07-30

Agents should not freely chat with each other. AI OS uses small structured messages and artifact references to minimize token usage and preserve auditability.

## Base Envelope

```json
{
  "schema_version": "1.0",
  "task_id": "task_20260730_0001",
  "message_id": "msg_0001",
  "correlation_id": "run_0001",
  "sender": "daily_mission_intake",
  "recipient": "executive",
  "message_type": "mission_brief",
  "objective": "Define the user's goal and constraints",
  "input": {},
  "constraints": [],
  "expected_output": "A workflow plan with verification gates",
  "priority": "normal",
  "deadline": null,
  "resource_budget": {
    "max_input_tokens": 4000,
    "max_output_tokens": 1200,
    "max_tool_calls": 3,
    "max_latency_ms": null,
    "max_cost_usd": null
  },
  "sensitivity": "normal",
  "approval_required": false,
  "artifact_refs": []
}
```

## Message Types

| Type | Purpose |
|---|---|
| `mission_brief` | Intake result sent to Master/Executive. |
| `difficulty_profile` | Complexity, risk, uncertainty, token, and tool estimate. |
| `resource_plan` | Candidate legal configurations and quota/cost estimates. |
| `route_decision` | Model/provider/tool configuration chosen for a node. |
| `workflow_plan` | DAG nodes, dependencies, checkpoints, and verification stages. |
| `task_assignment` | Bounded work request to an agent/service. |
| `tool_request` | Request to call a tool, with policy status and approval status. |
| `approval_request` | Human approval request for sensitive actions. |
| `checkpoint` | Persisted progress marker. |
| `evidence_packet` | Source/test/trace artifacts that support a claim. |
| `evaluation_result` | Output quality/correctness assessment. |
| `failure_report` | Structured failure record. |
| `result_report` | Final task report. |

## Sensitivity Levels

| Level | Meaning | Handling |
|---|---|---|
| `public` | Safe for logs and summaries | Full trace allowed. |
| `normal` | Regular project data | Trace metadata and summarized content. |
| `confidential` | Private code, documents, email, business data | Redact content by default; artifact refs only. |
| `secret` | Credentials, auth codes, tokens, passwords | Never put in prompts, logs, traces, screenshots, or artifact files. |

## Artifact References

Agents should pass references rather than large blobs.

```json
{
  "artifact_id": "artifact_0007",
  "kind": "source_summary",
  "path": "workspace/task_20260730_0001/evidence/github-policy-summary.md",
  "hash": "sha256:...",
  "sensitivity": "normal",
  "summary": "Official GitHub rate-limit and account policy evidence."
}
```

## Approval Request Shape

```json
{
  "schema_version": "1.0",
  "task_id": "task_20260730_0001",
  "message_type": "approval_request",
  "sender": "approval_agent",
  "recipient": "user",
  "objective": "Connect GitHub account via OAuth",
  "reason": "OAuth grants repository read access and may expose private code metadata.",
  "risk_level": "medium",
  "actions": [
    {
      "action": "open_oauth_flow",
      "provider": "github",
      "scopes": ["repo:read"],
      "reversible": true
    }
  ],
  "alternatives": [
    "Continue with public repositories only.",
    "Use a short-lived fine-grained token with narrower repository access."
  ],
  "expires_at": null
}
```

## Token-Minimizing Rules

- Send summaries and artifact refs, not full transcripts.
- Batch compatible requests into one message.
- Use deterministic schemas for state, quotas, and tool results.
- Use LLM summarization only when the reduced context will be reused.
- Include enough evidence to verify claims, but avoid repeating the same evidence across agents.

