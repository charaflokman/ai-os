# AI OS Data Model

Last updated: 2026-07-30

Phase 1 should use a local SQLite database plus filesystem artifacts. Schemas below are logical models; implementation can use JSON Schema, Pydantic, Zod, or SQL migrations after the stack is confirmed.

## Core Entities

### ProviderPolicy

```json
{
  "provider_id": "openrouter",
  "policy_status": "RESTRICTED",
  "multiple_accounts": "PROHIBITED",
  "free_quota_accumulation": "PROHIBITED",
  "api_automation": "ALLOWED",
  "browser_automation": "RESTRICTED",
  "account_switching": "PROHIBITED",
  "api_key_usage": "RESTRICTED",
  "free_tier_restrictions": "Free-model request limits and DDoS limits apply.",
  "policy_urls": ["https://openrouter.ai/terms"],
  "evidence_summary": "Official ToS prohibits creating multiple accounts as a single user to bypass limits.",
  "last_checked_at": "2026-07-30T00:00:00Z",
  "review_required_before_use": false
}
```

### AccountResource

```json
{
  "account_resource_id": "acct_google_user_001",
  "provider_id": "google",
  "account_identifier": "user-provided email or opaque local alias",
  "authentication_method": "oauth",
  "policy_status": "UNKNOWN",
  "available_models": [],
  "quota": null,
  "reset_time": null,
  "rpm": null,
  "tpm": null,
  "rpd": null,
  "actual_usage": {},
  "estimated_remaining_capacity": null,
  "last_policy_verification": "2026-07-30T00:00:00Z",
  "enabled": false
}
```

### CredentialRef

Credential values are never stored here.

```json
{
  "credential_ref_id": "cred_openai_default",
  "provider_id": "openai",
  "account_resource_id": "acct_openai_org_001",
  "secret_backend": "environment",
  "secret_name": "OPENAI_API_KEY",
  "scope_summary": "OpenAI API key for approved project/org.",
  "created_at": null,
  "rotated_at": null,
  "enabled": false
}
```

### ModelCatalogEntry

```json
{
  "model_id": "provider/model-name",
  "provider_id": "provider",
  "gateway_id": null,
  "task_types": ["coding", "research"],
  "context_window_tokens": null,
  "supports_tools": true,
  "supports_structured_output": true,
  "supports_vision": false,
  "supports_citations": false,
  "input_cost_per_million": null,
  "output_cost_per_million": null,
  "latency_profile": "unknown",
  "reliability_score": null,
  "policy_status": "UNKNOWN",
  "last_checked_at": null
}
```

### QuotaSnapshot

```json
{
  "quota_snapshot_id": "quota_0001",
  "provider_id": "openrouter",
  "account_resource_id": "acct_openrouter_001",
  "captured_at": "2026-07-30T00:00:00Z",
  "rpm_remaining": null,
  "tpm_remaining": null,
  "rpd_remaining": null,
  "credits_remaining": null,
  "reset_at": null,
  "source": "api",
  "confidence": "unknown"
}
```

### MissionBrief

```json
{
  "task_id": "task_20260730_0001",
  "objective": "",
  "success_criteria": [],
  "context": "",
  "required_output": "",
  "constraints": [],
  "resources": [],
  "deadline": null,
  "quality_target": "balanced",
  "risk_level": "low",
  "user_approval_policy": "approve_sensitive_actions",
  "known_unknowns": [],
  "open_questions": []
}
```

### WorkflowPlan

```json
{
  "task_id": "task_20260730_0001",
  "plan_id": "plan_0001",
  "nodes": [
    {
      "node_id": "research_policy",
      "kind": "research",
      "status": "pending",
      "depends_on": [],
      "assigned_to": "research_agent",
      "verification": ["source_urls_present", "claim_evidence_map_present"],
      "resource_budget": {}
    }
  ],
  "edges": [],
  "checkpoints": []
}
```

### RunTrace

```json
{
  "trace_id": "trace_0001",
  "task_id": "task_20260730_0001",
  "node_id": "research_policy",
  "agent": "source_citation_verifier",
  "model": null,
  "prompt_version": null,
  "skill_version": null,
  "tools_used": [],
  "input_tokens": 0,
  "output_tokens": 0,
  "latency_ms": 0,
  "result": "success",
  "errors": [],
  "retries": 0,
  "configuration_id": "config_0001",
  "redaction_status": "redacted"
}
```

### EvaluationResult

```json
{
  "evaluation_id": "eval_0001",
  "task_id": "task_20260730_0001",
  "node_id": "final_report",
  "criteria": [],
  "score": null,
  "passed": false,
  "evidence_refs": [],
  "residual_risks": [],
  "created_at": "2026-07-30T00:00:00Z"
}
```

### FailureRecord

```json
{
  "failure_id": "failure_0001",
  "task_id": "task_20260730_0001",
  "category": "tool_failure",
  "root_cause": "unknown",
  "impact": "node_retry",
  "recovery_action": "retry_with_backoff",
  "preventive_action": "add health check",
  "created_at": "2026-07-30T00:00:00Z"
}
```

## Relationship Summary

```mermaid
erDiagram
    ProviderPolicy ||--o{ AccountResource : governs
    AccountResource ||--o{ CredentialRef : references
    ProviderPolicy ||--o{ ModelCatalogEntry : constrains
    AccountResource ||--o{ QuotaSnapshot : reports
    MissionBrief ||--|| WorkflowPlan : becomes
    WorkflowPlan ||--o{ RunTrace : emits
    WorkflowPlan ||--o{ EvaluationResult : verifies
    WorkflowPlan ||--o{ FailureRecord : records
```

## Storage Rules

- Secrets: never stored in SQLite, markdown, logs, traces, screenshots, prompts, or artifacts.
- Emails and private documents: summarize and reference; store raw data only after explicit user approval.
- Provider policies: store source URLs, evidence summary, status, and last checked date.
- Trace data: redact inputs/outputs by default for confidential tasks.
- Artifacts: content-address important files with hashes for reproducibility.

