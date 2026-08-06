/**
 * AI OS Desktop — IPC contracts.
 *
 * The explicit application API between the (untrusted) renderer and the
 * desktop application layer. Every operation has a name, an input schema,
 * a typed output and an error classification. Nothing here imports the Core:
 * the service layer (desktop/service/appService.ts) is the only Core consumer.
 */

export type ErrorCode =
  | "VALIDATION_FAILED"
  | "NOT_FOUND"
  | "CORRUPTED"
  | "TASK_BUSY"
  | "AUTH"
  | "RATE_LIMIT"
  | "TIMEOUT"
  | "NETWORK_ERROR"
  | "PROVIDER_ERROR"
  | "QUOTA_EXHAUSTED"
  | "POLICY_BLOCK"
  | "MODEL_UNAVAILABLE"
  | "INVALID_REQUEST"
  | "MALFORMED"
  | "CONTEXT_TOO_LARGE"
  | "UNSUPPORTED"
  | "INTERNAL"
  | "UNKNOWN";

export class AppError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = "AppError";
    this.code = code;
  }
}

/** Classify an arbitrary thrown value into a structured application error. */
export function classifyError(error: unknown, fallback: ErrorCode = "UNKNOWN"): AppError {
  const raw = error instanceof Error ? error.message : String(error ?? "unknown error");
  const message = redact(raw);
  if (/validation|invalid_parameter|expected|must be|unknown field/iu.test(message)) return new AppError("VALIDATION_FAILED", message);
  if (/missing_json_file|not found|does not exist|no such|task .* غير موجودة/iu.test(message)) return new AppError("NOT_FOUND", message);
  if (/corrupted_json_file|corrupt|torn/iu.test(message)) return new AppError("CORRUPTED", message);
  if (/task_busy/iu.test(message)) return new AppError("TASK_BUSY", message);
  if (/^auth_error|AUTH_ERROR|authentication|unauthorized|401|invalid_api_key/iu.test(message)) return new AppError("AUTH", message);
  if (/rate_limit|429|quota_exhausted|insufficient_quota/iu.test(message)) {
    if (/quota_exhausted/iu.test(message)) return new AppError("QUOTA_EXHAUSTED", message);
    return new AppError("RATE_LIMIT", message);
  }
  if (/timeout|deadline|timed out|ETIMEDOUT/iu.test(message)) return new AppError("TIMEOUT", message);
  if (/network_error|ECONNREFUSED|ECONNRESET|ENOTFOUND|fetch failed|unreachable/iu.test(message)) return new AppError("NETWORK_ERROR", message);
  if (/provider_error|provider_unavailable/iu.test(message)) return new AppError("PROVIDER_ERROR", message);
  if (/policy_block|prohibited|policy_status/iu.test(message)) return new AppError("POLICY_BLOCK", message);
  if (/model_unavailable|no route|no_route|route.*not found/iu.test(message)) return new AppError("MODEL_UNAVAILABLE", message);
  if (/malformed|invalid_json|unexpected token/iu.test(message)) return new AppError("MALFORMED", message);
  if (/context.*(too|max)|context_window|CONTEXT_TOO_LARGE/iu.test(message)) return new AppError("CONTEXT_TOO_LARGE", message);
  if (/unsupported|not supported/iu.test(message)) return new AppError("UNSUPPORTED", message);
  if (/internal|unexpected error/iu.test(message)) return new AppError("INTERNAL", message);
  return new AppError(fallback, message);
}

function redact(value: string): string {
  // Redaction stays at the Core boundary; this is defense-in-depth for IPC.
  const patterns: RegExp[] = [
    /sk-[A-Za-z0-9_-]{8,}/g,
    /AIza[0-9A-Za-z_-]{8,}/g,
    /gh[pousr]_[A-Za-z0-9_-]{8,}/g,
    /AKIA[0-9A-Z]{8,}/g,
    /xox[baprs]-[A-Za-z0-9_-]{8,}/g,
    /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
    /(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  ];
  let out = value;
  for (const pattern of patterns) out = out.replace(pattern, "[REDACTED]");
  return out;
}

/* ------------------------------------------------------------------ */
/* Operation registry                                                   */
/* ------------------------------------------------------------------ */

export const OPERATIONS = [
  "app.info",
  "system.status",
  "task.create",
  "task.start",
  "task.get",
  "task.list",
  "task.traces",
  "agents.monitor",
  "providers.list",
  "models.list",
  "quota.list",
  "accounts.list",
  "account.enable",
  "capabilities.info",
  "audit.read",
  "memory.read",
  "failures.list",
  "doctor.run",
  "localModels.list",
  "localModels.pull",
  "localModels.pullProgress",
  "localModels.delete",
  "localModels.health",
  "setup.status",
  "setup.connections",
  "setup.save",
  "agent:list",
  "agent:get",
  "agent:register",
  "agent:update",
  "agent:delete",
  "workflow:list",
  "workflow:get",
  "workflow:create",
  "workflow:execute",
  "workflow:cancel",
  "task:events",
  "task:stats",
  "jarvis.getMode",
  "jarvis.switchMode",
  "jarvis.listModes",
  "jarvis.getRecommendations",
  "jarvis.listMemories",
  "jarvis.addMemory",
  "jarvis.deleteMemory",
  "jarvis.listLearnings",
  "jarvis.discoverHfModels",
] as const;

export type Operation = (typeof OPERATIONS)[number];

export interface OperationContext {
  operation: Operation;
  params: unknown;
}

/* ------------------------------------------------------------------ */
/* View contracts (typed outputs — never contain secret material)      */
/* ------------------------------------------------------------------ */

export interface AppInfoView {
  appName: string;
  version: string;
  electron: string;
  node: string;
  root: string;
  workspaceRoot: string;
  phase: "phase1" | "phase2";
  startedAt: string;
}

export interface ProviderView {
  providerId: string;
  kind: "mock" | "real";
  enabled: boolean;
  authenticationMethod: string;
  policyStatus: string;
  operational: "available" | "unavailable" | "unknown";
  credentialPresent: boolean;
  modelCount: number;
  quota: { source: string; remainingRequests: number | null; remainingTokens: number | null } | null;
}

export interface ModelView {
  modelId: string;
  providerId: string;
  contextWindow: number;
  capabilities: string[];
  qualityScore: number;
  policyStatus: string;
}

export interface QuotaView {
  providerId: string;
  source: string;
  remainingRequests: number | null;
  remainingTokens: number | null;
  requestsLimit: number | null;
  tokensLimit: number | null;
  resetAt: string | null;
  known: boolean;
}

export interface AuditEntryView {
  seq: number;
  timestamp: string;
  level: string;
  event: string;
  taskId: string;
  nodeId: string | null;
}

export interface AuditView {
  taskId: string | null;
  integrity: "VALID" | "INVALID" | "UNAVAILABLE";
  entries: AuditEntryView[];
}

export interface LocalModelView {
  name: string;
  sizeBytes: number | null;
  modifiedAt: string | null;
  runtimeId: string;
}

export interface LocalRuntimeView {
  runtimeId: string;
  running: boolean;
  modelCount: number;
  detail: string;
}

export interface PullSessionView {
  name: string;
  status: "downloading" | "done" | "error";
  percent: number | null;
  error: string | null;
}

export interface PullStartView {
  started: boolean;
  session: PullSessionView;
}

export interface DeleteLocalModelView {
  deleted: boolean;
  message: string;
}

export interface MemoryEntryView {
  id: string;
  taskId: string;
  nodeId: string;
  recordedAt: string;
  content: string;
}

export interface MemoryView {
  taskId: string;
  integrity: "VALID" | "INVALID" | "UNAVAILABLE";
  digest: string | null;
  entries: MemoryEntryView[];
}

export interface FailureView {
  recordId: string;
  taskId: string;
  nodeId: string;
  phase: string;
  code: string;
  message: string;
  route: string | null;
  attempt: number;
  timestamp: string;
}

export interface FailuresView {
  integrity: "VALID" | "INVALID" | "UNAVAILABLE";
  records: FailureView[];
}

export interface DoctorView {
  name: string;
  result: "PASS" | "WARN" | "FAIL" | "SKIP";
  ok: boolean;
  message: string;
}

export interface TaskSummaryView {
  taskId: string;
  status: string;
  operational: string;
  health: string;
  updatedAt: string;
  warnings: number;
  objective: string;
}

export interface TaskDetailView {
  taskId: string;
  state: unknown;
  plan: unknown;
  derived: { status: string; operational: string; health: string };
  traceTail: string[];
  exists: boolean;
  corrupted: boolean;
}

export interface CreateTaskView {
  complete: boolean;
  questions: string[];
  mission: {
    taskId: string;
    objective: string;
    riskLevel: string;
    qualityTarget: string;
    userApprovalPolicy: string;
  } | null;
}

export interface StartTaskView {
  taskId: string;
  status: string;
  report: unknown;
}

export interface SystemStatusView {
  schemaVersion: number;
  generatedAt: string;
  health: string;
  workspace: Record<string, number>;
  tasks: TaskSummaryView[];
  providers: ProviderView[];
  warnings: string[];
}

/* ------------------------------------------------------------------ */
/* Agent System views (never contain secret material)                  */
/* ------------------------------------------------------------------ */

export type AgentRoleView = "planner" | "researcher" | "coder" | "tester" | "reviewer" | "security" | "custom";

export interface AgentView {
  id: string;
  name: string;
  description: string;
  role: AgentRoleView;
  model: string;
  skills: string[];
  tools: string[];
  permissions: string[];
  contextWindow: number;
  maxTokens: number;
  temperature: number;
  systemPrompt: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AgentsView {
  agents: AgentView[];
}

export interface AgentRegisterInput {
  id?: string;
  name: string;
  description?: string;
  role: AgentRoleView;
  model: string;
  skills?: string[];
  tools?: string[];
  permissions?: string[];
  contextWindow: number;
  maxTokens: number;
  temperature: number;
  systemPrompt?: string;
  enabled?: boolean;
}

export type WorkflowStatusView = "pending" | "running" | "paused" | "completed" | "failed" | "cancelled";
export type WorkflowStepStatusView = "pending" | "running" | "completed" | "failed" | "skipped" | "cancelled";

export interface WorkflowStepView {
  stepId: string;
  agentId: string;
  title: string;
  task: string;
  kind: string;
  status: WorkflowStepStatusView;
  retries: number;
  maxRetries: number;
  error: string | null;
  dependencies: string[];
}

export interface WorkflowView {
  workflowId: string;
  name: string;
  description: string;
  status: WorkflowStatusView;
  steps: WorkflowStepView[];
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
}

export interface WorkflowsView {
  workflows: WorkflowView[];
}

export interface WorkflowStepInput {
  stepId: string;
  agentId: string;
  title: string;
  task: string;
  kind?: string;
  dependsOn?: string[];
  maxRetries?: number;
}

export interface WorkflowCreateInput {
  name: string;
  description?: string;
  steps: WorkflowStepInput[];
}

export interface WorkflowCreateView {
  workflow: WorkflowView;
}

export interface WorkflowExecuteView {
  workflow: WorkflowView;
}

export type TaskEventTypeView = "started" | "progress" | "completed" | "failed" | "retry";

export interface TaskEventView {
  eventId: string;
  taskId: string;
  type: TaskEventTypeView;
  message: string;
  createdAt: string;
}

export interface TaskEventsView {
  events: TaskEventView[];
}

export interface TaskStatsView {
  totalEvents: number;
  byType: Record<string, number>;
  byTask: Record<string, number>;
}

/* ------------------------------------------------------------------ */
/* Control Center views (never contain secret material)                */
/* ------------------------------------------------------------------ */

export interface AccountView {
  providerId: string;
  accountResourceId: string;
  accountIdentifier: string;
  kind: "mock" | "env" | "oauth";
  envName: string | null;
  authenticationMethod: string;
  enabled: boolean;
  credentialPresent: boolean;
  registeredAt: string | null;
}

export interface AccountsView {
  accounts: AccountView[];
}

export interface AccountEnableView {
  accountResourceId: string;
  enabled: boolean;
}

export interface CapabilityFlagView {
  supported: boolean;
  integrationPoint: string;
}

export interface CapabilitiesView {
  missionOptions: {
    qualityTargets: string[];
    collaborationModes: string[];
  };
  execution: {
    streaming: CapabilityFlagView;
    structuredOutput: CapabilityFlagView;
    tools: CapabilityFlagView;
    approvals: CapabilityFlagView;
    cancellation: CapabilityFlagView;
    routingOverride: CapabilityFlagView;
  };
}

export interface TraceView {
  traceId: string;
  taskId: string;
  nodeId: string;
  agent: string;
  model: string | null;
  providerId: string | null;
  runId: string | null;
  fallbackUsed: boolean | null;
  recoveryAttempts: number | null;
  result: "success" | "failure" | "blocked";
  retries: number;
  errors: string[];
  toolsUsed: string[];
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  quota: { source: string; remainingRequests: number | null; remainingTokens: number | null } | null;
  timestamp: string;
}

export interface TracesView {
  taskId: string;
  traces: TraceView[];
}

export interface AgentProbeView {
  taskId: string;
  nodeId: string;
  nodeKind: string;
  nodeTitle: string;
  nodeStatus: string;
  taskStatus: string;
  taskOperational: string;
  stage: string;
  startedAt: string | null;
  elapsedMs: number | null;
  providerId: string | null;
  modelId: string | null;
  attempt: number | null;
}

export interface AgentsMonitorView {
  agents: AgentProbeView[];
}

/* ------------------------------------------------------------------ */
/* First-run setup views (never contain secret material)               */
/* ------------------------------------------------------------------ */

export type SetupStorageBackend = "dpapi" | "session";

export interface SetupProviderView {
  providerId: string;
  /** env var name for the credential (metadata only, never a value). */
  envName: string;
  requiresKey: boolean;
  configured: boolean;
}

export interface SetupLocalRuntimeView {
  runtimeId: string;
  requiresKey: boolean;
  running: boolean;
}

export interface SetupStatusView {
  completed: boolean;
  storage: SetupStorageBackend;
  providers: SetupProviderView[];
  local: SetupLocalRuntimeView[];
}

export interface SetupCheckView {
  providerId: string;
  status: "ok" | "failed" | "skipped";
  message: string;
}

export interface SetupConnectionsView {
  checks: SetupCheckView[];
}

export interface SetupProviderInput {
  providerId: string;
  apiKey: string;
}

export interface SetupSaveView {
  completed: boolean;
  storage: SetupStorageBackend;
  providers: SetupProviderView[];
}

/* ------------------------------------------------------------------ */
/* JARVIS Desktop views (never contain secret material)               */
/* ------------------------------------------------------------------ */

export interface JarvisModeView {
  id: string;
  name: string;
  description: string;
  preferredAgents: string[];
  preferredSkills: string[];
  preferredTools: string[];
  preferredWorkflows: string[];
  permissions: string[];
  isActive: boolean;
}

export interface RecommendationView {
  id: string;
  entityId: string;
  entityKind: string;
  text: string;
  explanations: string[];
  score: number;
}

export interface MemoryViewEntry {
  id: string;
  type: string;
  content: string;
  source: string;
  confidence: string;
  createdAt: string;
  updatedAt: string;
  importance: number;
  tags: string[];
  scope: string;
}

export interface LearningViewEntry {
  type: "feedback" | "signal" | "routing";
  entityId: string;
  entityKind: string;
  text: string;
  timestamp: string;
}

export interface HfModelView {
  modelId: string;
  displayName: string;
  inferenceProvider: string;
  capabilities: string[];
  contextWindow: number;
  inputCostPerMillion: number;
  outputCostPerMillion: number;
  available: boolean;
}
