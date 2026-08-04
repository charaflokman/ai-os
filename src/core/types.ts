export type PolicyStatus = "ALLOWED" | "RESTRICTED" | "PROHIBITED" | "UNKNOWN";
export type ProviderKind = "openai" | "anthropic" | "google_gemini" | "openrouter" | "local" | "mistral" | "deepseek" | "groq" | "future";
export type QualityTarget = "fastest" | "balanced" | "highest" | "research_grade" | "production_grade";
export type RiskLevel = "low" | "medium" | "high";
export type InterfaceMode = "simple" | "normal" | "advanced";
export type NodeStatus = "pending" | "running" | "completed" | "failed" | "blocked" | "skipped";
export type MessageType =
  | "mission_brief"
  | "difficulty_profile"
  | "resource_plan"
  | "route_decision"
  | "workflow_plan"
  | "task_assignment"
  | "tool_request"
  | "approval_request"
  | "checkpoint"
  | "evidence_packet"
  | "evaluation_result"
  | "failure_report"
  | "result_report";

export interface ResourceBudget {
  maxInputTokens?: number;
  maxOutputTokens?: number;
  maxToolCalls?: number;
  maxLatencyMs?: number;
  maxCostUsd?: number;
}

export interface AgentMessage<TInput = unknown> {
  schemaVersion: "1.0";
  taskId: string;
  messageId: string;
  correlationId: string;
  sender: string;
  recipient: string;
  messageType: MessageType;
  objective: string;
  input: TInput;
  constraints: string[];
  expectedOutput: string;
  priority: "low" | "normal" | "high";
  deadline: string | null;
  resourceBudget: ResourceBudget;
  sensitivity: "public" | "normal" | "confidential" | "secret";
  approvalRequired: boolean;
  artifactRefs: ArtifactRef[];
}

export interface ArtifactRef {
  artifactId: string;
  kind: string;
  path: string;
  hash?: string;
  sensitivity: "public" | "normal" | "confidential" | "secret";
  summary: string;
}

export interface ProviderPolicy {
  providerId: string;
  policyStatus: PolicyStatus;
  multipleAccounts: PolicyStatus;
  freeQuotaAccumulation: PolicyStatus;
  apiAutomation: PolicyStatus;
  browserAutomation: PolicyStatus;
  accountSwitching: PolicyStatus;
  apiKeyUsage: PolicyStatus;
  freeTierRestrictions: string;
  policyUrls: string[];
  evidenceSummary: string;
  lastCheckedAt: string;
  reviewRequiredBeforeUse: boolean;
}

export interface CredentialRef {
  credentialRefId: string;
  providerId: string;
  accountResourceId: string;
  secretBackend: "environment" | "keychain" | "file" | "prompt";
  secretName: string;
  scopeSummary: string;
  createdAt: string | null;
  rotatedAt: string | null;
  enabled: boolean;
}

export interface AccountResource {
  accountResourceId: string;
  providerId: string;
  accountIdentifier: string;
  authenticationMethod: "mock" | "api_key" | "oauth" | "local";
  policyStatus: PolicyStatus;
  enabled: boolean;
  availableModels: string[];
  quota: QuotaSnapshot | null;
  lastPolicyVerification: string | null;
}

export interface ModelCapability {
  tools: boolean;
  structuredOutput: boolean;
  vision: boolean;
  citations: boolean;
  code: boolean;
}

export interface ModelCatalogEntry {
  modelId: string;
  providerId: string;
  providerKind: ProviderKind;
  displayName: string;
  taskTypes: string[];
  contextWindowTokens: number;
  supports: ModelCapability;
  inputCostPerMillion: number;
  outputCostPerMillion: number;
  latencyMs: number;
  qualityScore: number;
  reliabilityScore: number;
  policyStatus: PolicyStatus;
  available: boolean;
}

export interface QuotaSnapshot {
  quotaSnapshotId: string;
  providerId: string;
  accountResourceId: string;
  capturedAt: string;
  rpmLimit: number;
  tpmLimit: number;
  rpdLimit: number;
  rpmRemaining: number;
  tpmRemaining: number;
  rpdRemaining: number;
  creditsRemaining: number | null;
  resetAt: string;
  source: "mock" | "api" | "manual";
  confidence: "low" | "medium" | "high" | "unknown";
}

export interface MissionBrief {
  taskId: string;
  objective: string;
  successCriteria: string[];
  context: string;
  requiredOutput: string;
  constraints: string[];
  resources: string[];
  deadline: string | null;
  qualityTarget: QualityTarget;
  riskLevel: RiskLevel;
  userApprovalPolicy: "autonomous_low_risk" | "approve_sensitive_actions" | "approve_major_decisions";
  knownUnknowns: string[];
  openQuestions: string[];
}

export interface IntakeResult {
  complete: boolean;
  questions: string[];
  mission?: MissionBrief;
  missingFields: string[];
}

export interface DifficultyProfile {
  reasoningComplexity: "low" | "medium" | "high";
  codingComplexity: "low" | "medium" | "high";
  researchComplexity: "low" | "medium" | "high";
  contextRequirements: "small" | "medium" | "large";
  toolComplexity: "none" | "simple" | "multi_tool" | "stateful";
  uncertainty: "low" | "medium" | "high";
  risk: RiskLevel;
  expectedInputTokens: number;
  expectedOutputTokens: number;
  expectedToolCalls: number;
}

export interface WorkflowNode {
  nodeId: string;
  kind: "intake" | "planning" | "research" | "coding" | "testing" | "approval" | "evaluation" | "reporting" | "writing";
  title: string;
  status: NodeStatus;
  dependsOn: string[];
  assignedTo: string;
  expectedTokens: number;
  verification: string[];
  requiresApproval: boolean;
  route?: RouteDecision;
  outputRef?: string;
  error?: string;
}

export interface WorkflowPlan {
  taskId: string;
  planId: string;
  nodes: WorkflowNode[];
  createdAt: string;
  updatedAt: string;
}

export interface RouteDecision {
  providerId: string;
  providerKind: ProviderKind;
  accountResourceId: string;
  modelId: string;
  reason: string;
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  estimatedLatencyMs: number;
  estimatedCostUsd: number;
  fallbackModelIds: string[];
}

export interface AllocationPart {
  providerId: string;
  accountResourceId: string;
  modelId: string;
  allocatedTokens: number;
}

export interface ResourcePlan {
  taskId: string;
  legalCandidates: RouteDecision[];
  selected: RouteDecision | null;
  splitAllocation: AllocationPart[];
  blockedReasons: string[];
}

export interface ApprovalRequest {
  taskId: string;
  objective: string;
  reason: string;
  riskLevel: RiskLevel;
  actions: string[];
  alternatives: string[];
  approved: boolean;
}

/**
 * Phase 8 — operational trace metadata. Optional fields are filled by the
 * production executor; consumers must tolerate their absence. `providerId` /
 * `accountResourceId` reuse the RouteDecision ids (never invented; null on
 * dispatch failures with no route). `fallbackUsed`, `recoveryAttempts` and
 * `runId` answer "was retry/fallback/recovery used and in which run?".
 * `quota` is a snapshot of the executing account's quota at record time or
 * null when quota is unknown — numbers are never fabricated.
 */
export interface RunTrace {
  traceId: string;
  taskId: string;
  nodeId: string;
  agent: string;
  model: string | null;
  providerId?: string | null;
  accountResourceId?: string | null;
  runId?: string | null;
  fallbackUsed?: boolean;
  recoveryAttempts?: number;
  quota?: { source: string; remainingRequests: number | null; remainingTokens: number | null } | null;
  promptVersion: string | null;
  skillVersion: string | null;
  toolsUsed: string[];
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  result: "success" | "failure" | "blocked";
  errors: string[];
  retries: number;
  configurationId: string;
  redactionStatus: "redacted" | "not_needed";
  timestamp: string;
}

export interface TaskState {
  taskId: string;
  status: "created" | "running" | "blocked" | "failed" | "completed" | "interrupted";
  currentNodeId: string | null;
  completedNodeIds: string[];
  failedNodeIds: string[];
  approvals: ApprovalRequest[];
  routeHistory: RouteDecision[];
  /**
   * Phase 6 — write-ahead intent marker. Persisted BEFORE a provider call so a
   * crash leaves an identifiable record of work that may have started. Never
   * used to auto-resume; recovery is a deliberate, user-visible decision.
   */
  inFlight: { nodeId: string; startedAt: string; attempt: number } | null;
  /**
   * Phase 6 — durable degradation notes. Storage effects (audit/memory/failure
   * ledger/traces) that failed are recorded here instead of blocking the task
   * outcome commit; the task state remains authoritative and honest.
   */
  warnings: string[];
  updatedAt: string;
}

export interface ResultReport {
  taskId: string;
  objective: string;
  finalResult: string;
  workCompleted: string[];
  agentsUsed: string[];
  modelsUsed: string[];
  toolsUsed: string[];
  tokensConsumed: number;
  quotaImpact: string[];
  failures: string[];
  retries: number;
  qualityAssessment: string;
  remainingIssues: string[];
  recommendations: string[];
}

export interface ExecutionOptions {
  interruptAfterCompletedNodes?: number;
  approvals?: Record<string, boolean>;
  preferStreaming?: boolean;
  outputSchema?: import("./schema.ts").JsonSchema | null;
  toolAllowlist?: string[];
  maxToolIterations?: number;
  signal?: AbortSignal;
  retryPolicy?: import("./retry.ts").RetryPolicy;
  evaluate?: boolean;
  recoveryAttempts?: number;
  deferredBudget?: boolean;
}

export interface ExecutionResult {
  state: TaskState;
  report?: ResultReport;
  interrupted: boolean;
}
