/**
 * AI OS Desktop — IPC input validation.
 *
 * Hand-rolled validators (no dependencies). Every operation validates its
 * params against an explicit schema: unknown keys are rejected, types are
 * checked, lengths are bounded. Malformed input produces VALIDATION_FAILED
 * before any Core call.
 */

import { AppError, type Operation } from "./contracts.ts";

export const LIMITS = {
  objective: 4000,
  stringItem: 500,
  arrayItems: 20,
  taskId: 80,
  auditLimit: 200,
  traceTail: 100,
  setupApiKey: 512,
  agentId: 80,
  agentName: 120,
  agentDescription: 500,
  agentSystemPrompt: 4000,
  agentArrayItem: 120,
  workflowId: 80,
  workflowName: 120,
  workflowDescription: 500,
  stepId: 40,
  stepTitle: 300,
  stepTask: 2000,
  maxSteps: 20,
} as const;

export const TASK_ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/u;
export const AGENT_ID_PATTERN = /^agent_[A-Za-z0-9_-]{1,64}$/u;

export const AGENT_ROLES = ["planner", "researcher", "coder", "tester", "reviewer", "security", "custom"] as const;
export const WORKFLOW_STEP_KINDS = ["planning", "research", "coding", "testing", "evaluation", "writing"] as const;

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fail(message: string): never {
  throw new AppError("VALIDATION_FAILED", message);
}

function checkTaskId(value: unknown): string {
  if (typeof value !== "string" || !TASK_ID_PATTERN.test(value)) fail("invalid taskId");
  return value;
}

function checkString(value: unknown, name: string, max: number, required = true): string | undefined {
  if (value === undefined && !required) return undefined;
  if (typeof value !== "string") fail(`${name} must be a string`);
  if (value.length > max) fail(`${name} exceeds ${max} characters`);
  return value;
}

function checkStringArray(value: unknown, name: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) fail(`${name} must be an array of strings`);
  if (value.length > LIMITS.arrayItems) fail(`${name} exceeds ${LIMITS.arrayItems} items`);
  for (const item of value) {
    if (typeof item !== "string" || item.length > LIMITS.stringItem) fail(`${name} contains an invalid item`);
  }
  return value;
}

function checkQualityTarget(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  const allowed = ["fastest", "balanced", "high_quality", "research_grade", "production_grade"];
  if (typeof value !== "string" || !allowed.includes(value)) fail("invalid qualityTarget");
  return value;
}

function checkCollaboration(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  const allowed = ["autonomous", "approvals", "continuous", "final_report"];
  if (typeof value !== "string" || !allowed.includes(value)) fail("invalid collaboration");
  return value;
}

function checkLimit(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > LIMITS.auditLimit) {
    fail("invalid limit");
  }
  return value;
}

/** Validate a raw IPC params payload for an operation. Returns the typed params. */
export function validateParams(operation: Operation, params: unknown): Record<string, unknown> {
  if (params === undefined || params === null) params = {};
  if (!isPlainObject(params)) fail("params must be an object");

  const allowed = ALLOWED_FIELDS[operation];
  for (const key of Object.keys(params)) {
    if (!allowed.has(key)) fail(`unknown field: ${key}`);
  }

  switch (operation) {
    case "app.info":
    case "system.status":
    case "providers.list":
    case "models.list":
    case "quota.list":
    case "failures.list":
      return {};
    case "task.create": {
      const objective = checkString(params.objective, "objective", LIMITS.objective);
      if (objective === undefined || objective.trim().length === 0) fail("objective is required");
      return {
        objective: objective.trim(),
        successCriteria: checkStringArray(params.successCriteria, "successCriteria"),
        context: checkString(params.context, "context", LIMITS.objective, false),
        constraints: checkStringArray(params.constraints, "constraints"),
        resources: checkStringArray(params.resources, "resources"),
        requiredOutput: checkString(params.requiredOutput, "requiredOutput", LIMITS.objective, false),
        qualityTarget: checkQualityTarget(params.qualityTarget),
        collaboration: checkCollaboration(params.collaboration),
      };
    }
    case "task.start": {
      const answers: Record<string, unknown> = {};
      if (params.objective !== undefined) {
        const objective = checkString(params.objective, "objective", LIMITS.objective);
        if (objective === undefined || objective.trim().length === 0) fail("objective is required");
        answers.objective = objective.trim();
      }
      for (const key of ["successCriteria", "constraints", "resources"]) {
        const value = checkStringArray(params[key], key);
        if (value !== undefined) answers[key] = value;
      }
      for (const key of ["context", "requiredOutput"]) {
        const value = checkString(params[key], key, LIMITS.objective, false);
        if (value !== undefined) answers[key] = value;
      }
      const qualityTarget = checkQualityTarget(params.qualityTarget);
      if (qualityTarget !== undefined) answers.qualityTarget = qualityTarget;
      const collaboration = checkCollaboration(params.collaboration);
      if (collaboration !== undefined) answers.collaboration = collaboration;
      return answers;
    }
    case "task.get": {
      return { taskId: checkTaskId(params.taskId) };
    }
    case "task.list":
      return {};
    case "task.traces": {
      const out: Record<string, unknown> = { limit: checkLimit(params.limit) ?? 60 };
      out.taskId = checkTaskId(params.taskId);
      return out;
    }
    case "agents.monitor":
      return {};
    case "accounts.list":
      return {};
    case "account.enable": {
      const accountResourceId = checkString(params.accountResourceId, "accountResourceId", LIMITS.taskId);
      if (accountResourceId === undefined) fail("accountResourceId is required");
      if (typeof params.enabled !== "boolean") fail("enabled must be a boolean");
      return { accountResourceId, enabled: params.enabled };
    }
    case "capabilities.info":
      return {};
    case "audit.read": {
      const out: Record<string, unknown> = { limit: checkLimit(params.limit) ?? 50 };
      if (params.taskId !== undefined) out.taskId = checkTaskId(params.taskId);
      return out;
    }
    case "memory.read": {
      return { taskId: checkTaskId(params.taskId) };
    }
    case "doctor.run": {
      if (params.strict !== undefined && typeof params.strict !== "boolean") fail("strict must be a boolean");
      return { strict: params.strict === true };
    }
    case "localModels.list":
    case "localModels.health":
      return {};
    case "localModels.pull":
    case "localModels.pullProgress":
    case "localModels.delete": {
      const name = checkString(params.name, "name", LIMITS.taskId);
      if (name === undefined || name.trim().length === 0) fail("name is required");
      return { name: name.trim() };
    }
    case "setup.status":
      return {};
    case "setup.connections":
      return { providers: checkSetupProviders(params.providers) };
    case "setup.save": {
      if (params.skip !== undefined && typeof params.skip !== "boolean") fail("skip must be a boolean");
      return { providers: checkSetupProviders(params.providers, false), skip: params.skip === true };
    }
    case "agent:list":
      return {};
    case "agent:get":
      return { agentId: checkAgentId(params.agentId) };
    case "agent:register":
      return checkAgentInput(params);
    case "agent:update": {
      const agentId = checkAgentId(params.agentId);
      return { agentId, ...checkAgentInput(params, true) };
    }
    case "agent:delete":
      return { agentId: checkAgentId(params.agentId) };
    case "workflow:list":
      return {};
    case "workflow:get":
      return { workflowId: checkWorkflowId(params.workflowId) };
    case "workflow:create":
      return checkWorkflowInput(params);
    case "workflow:execute":
      return { workflowId: checkWorkflowId(params.workflowId) };
    case "workflow:cancel":
      return { workflowId: checkWorkflowId(params.workflowId) };
    case "task:events": {
      const out: Record<string, unknown> = {};
      if (params.taskId !== undefined) out.taskId = checkString(params.taskId, "taskId", LIMITS.workflowId);
      return out;
    }
    case "task:stats":
      return {};
    case "jarvis.getMode":
    case "jarvis.listModes":
    case "jarvis.listMemories":
    case "jarvis.listLearnings":
      return {};
    case "jarvis.switchMode": {
      const modeId = checkString(params.modeId, "modeId", LIMITS.agentId);
      if (modeId === undefined || modeId.trim().length === 0) fail("modeId is required");
      return { modeId: modeId.trim() };
    }
    case "jarvis.getRecommendations": {
      const out: Record<string, unknown> = {};
      if (params.taskType !== undefined) out.taskType = checkString(params.taskType, "taskType", LIMITS.agentId);
      if (params.requiredCapabilities !== undefined) out.requiredCapabilities = checkStringArrayBounded(params.requiredCapabilities, "requiredCapabilities");
      if (params.privacyLevel !== undefined) {
        if (params.privacyLevel !== "LOCAL_ONLY" && params.privacyLevel !== "STANDARD") fail("invalid privacyLevel");
        out.privacyLevel = params.privacyLevel;
      }
      if (params.estimatedTokens !== undefined) out.estimatedTokens = checkPositiveInt(params.estimatedTokens, "estimatedTokens");
      return out;
    }
    case "jarvis.addMemory": {
      const type = checkString(params.type, "type", LIMITS.agentId);
      if (!type) fail("type is required");
      const content = checkString(params.content, "content", LIMITS.objective);
      if (!content || content.trim().length === 0) fail("content is required");
      const source = checkString(params.source, "source", LIMITS.agentId);
      if (!source) fail("source is required");
      const confidence = checkString(params.confidence, "confidence", LIMITS.agentId);
      if (!confidence) fail("confidence is required");
      const scope = checkString(params.scope, "scope", LIMITS.agentId);
      if (!scope) fail("scope is required");
      const tags = checkStringArrayBounded(params.tags, "tags");
      return {
        type: type.trim(),
        content: content.trim(),
        source: source.trim(),
        confidence: confidence.trim(),
        scope: scope.trim(),
        tags: tags ?? [],
      };
    }
    case "jarvis.deleteMemory": {
      const id = checkString(params.id, "id", LIMITS.agentId);
      if (id === undefined || !id.startsWith("mem_")) fail("invalid memory ID");
      return { id };
    }
    case "jarvis.discoverHfModels": {
      const out: Record<string, unknown> = {};
      if (params.query !== undefined) out.query = checkString(params.query, "query", LIMITS.agentId);
      return out;
    }
    default:
      fail(`unsupported operation: ${operation}`);
  }
}

function checkAgentId(value: unknown): string {
  if (typeof value !== "string" || !AGENT_ID_PATTERN.test(value)) fail("invalid agentId");
  return value;
}

function checkWorkflowId(value: unknown): string {
  if (typeof value !== "string" || !TASK_ID_PATTERN.test(value)) fail("invalid workflowId");
  return value;
}

function checkStringArrayBounded(value: unknown, name: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) fail(`${name} must be an array of strings`);
  if (value.length > LIMITS.arrayItems) fail(`${name} exceeds ${LIMITS.arrayItems} items`);
  for (const item of value) {
    if (typeof item !== "string" || item.length > LIMITS.agentArrayItem) fail(`${name} contains an invalid item`);
  }
  return value;
}

function checkPositiveInt(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) fail(`${name} must be a positive integer`);
  return value;
}

/** Shared validator for agent:register (required) and agent:update (optional). */
function checkAgentInput(params: Record<string, unknown>, optional = false): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const name = checkString(params.name, "name", LIMITS.agentName, !optional);
  if (name !== undefined) {
    if (name.trim().length === 0) fail("name must not be empty");
    out.name = name.trim();
  }
  const id = checkString(params.id, "id", LIMITS.agentId, false);
  if (id !== undefined && !AGENT_ID_PATTERN.test(id)) fail("invalid agentId");
  if (id !== undefined) out.id = id;
  const description = checkString(params.description, "description", LIMITS.agentDescription, false);
  if (description !== undefined) out.description = description;
  const role = checkString(params.role, "role", 24, !optional);
  if (role !== undefined) {
    if (!(AGENT_ROLES as readonly string[]).includes(role)) fail("invalid role");
    out.role = role;
  }
  const model = checkString(params.model, "model", LIMITS.agentId, !optional);
  if (model !== undefined) {
    if (model.trim().length === 0) fail("model must not be empty");
    out.model = model.trim();
  }
  for (const key of ["skills", "tools", "permissions"]) {
    const value = checkStringArrayBounded(params[key], key);
    if (value !== undefined) out[key] = value;
  }
  if (params.contextWindow !== undefined) out.contextWindow = checkPositiveInt(params.contextWindow, "contextWindow");
  if (params.maxTokens !== undefined) out.maxTokens = checkPositiveInt(params.maxTokens, "maxTokens");
  if (params.temperature !== undefined) {
    const temperature = params.temperature;
    if (typeof temperature !== "number" || !Number.isFinite(temperature) || temperature < 0 || temperature > 2) fail("temperature must be between 0 and 2");
    out.temperature = temperature;
  }
  const systemPrompt = checkString(params.systemPrompt, "systemPrompt", LIMITS.agentSystemPrompt, false);
  if (systemPrompt !== undefined) out.systemPrompt = systemPrompt;
  if (params.enabled !== undefined) {
    if (typeof params.enabled !== "boolean") fail("enabled must be a boolean");
    out.enabled = params.enabled;
  }
  return out;
}

function checkWorkflowStep(value: unknown, index: number): Record<string, unknown> {
  if (!isPlainObject(value)) fail(`steps[${index}] must be an object`);
  const out: Record<string, unknown> = {};
  const stepId = checkString(value.stepId, `steps[${index}].stepId`, LIMITS.stepId);
  if (stepId === undefined) fail(`steps[${index}].stepId is required`);
  out.stepId = stepId;
  const agentId = checkString(value.agentId, `steps[${index}].agentId`, LIMITS.agentId);
  if (agentId === undefined) fail(`steps[${index}].agentId is required`);
  out.agentId = agentId;
  const title = checkString(value.title, `steps[${index}].title`, LIMITS.stepTitle);
  if (title === undefined || title.trim().length === 0) fail(`steps[${index}].title is required`);
  out.title = title.trim();
  const task = checkString(value.task, `steps[${index}].task`, LIMITS.stepTask);
  if (task === undefined || task.trim().length === 0) fail(`steps[${index}].task is required`);
  out.task = task.trim();
  const kind = checkString(value.kind, `steps[${index}].kind`, 24, false);
  if (kind !== undefined) {
    if (!(WORKFLOW_STEP_KINDS as readonly string[]).includes(kind)) fail(`steps[${index}].kind is invalid`);
    out.kind = kind;
  }
  const dependsOn = checkStringArrayBounded(value.dependsOn, `steps[${index}].dependsOn`);
  if (dependsOn !== undefined) out.dependsOn = dependsOn;
  if (value.maxRetries !== undefined) {
    if (typeof value.maxRetries !== "number" || !Number.isInteger(value.maxRetries) || value.maxRetries < 0 || value.maxRetries > 5) {
      fail(`steps[${index}].maxRetries must be an integer between 0 and 5`);
    }
    out.maxRetries = value.maxRetries;
  }
  return out;
}

function checkWorkflowInput(params: Record<string, unknown>): Record<string, unknown> {
  const name = checkString(params.name, "name", LIMITS.workflowName);
  if (name === undefined || name.trim().length === 0) fail("name is required");
  const out: Record<string, unknown> = { name: name.trim() };
  const description = checkString(params.description, "description", LIMITS.workflowDescription, false);
  if (description !== undefined) out.description = description;
  if (!Array.isArray(params.steps)) fail("steps must be an array");
  if (params.steps.length === 0) fail("steps must not be empty");
  if (params.steps.length > LIMITS.maxSteps) fail(`steps exceeds ${LIMITS.maxSteps} items`);
  out.steps = params.steps.map((step, index) => checkWorkflowStep(step, index));
  return out;
}

/** Providers array for setup ops: bounded, typed, never echoes values. */
function checkSetupProviders(value: unknown, required = true): Array<{ providerId: string; apiKey: string }> {
  if (value === undefined && !required) return [];
  if (!Array.isArray(value)) fail("providers must be an array");
  if (value.length > SETUP_PROVIDER_MAX) fail(`providers exceeds ${SETUP_PROVIDER_MAX} items`);
  const out: Array<{ providerId: string; apiKey: string }> = [];
  for (const item of value) {
    if (!isPlainObject(item)) fail("providers contains an invalid item");
    const providerId = checkString(item.providerId, "providerId", LIMITS.taskId);
    if (providerId === undefined) fail("providerId is required");
    const apiKey = checkString(item.apiKey, "apiKey", LIMITS.setupApiKey);
    if (apiKey === undefined) fail("apiKey is required");
    out.push({ providerId, apiKey });
  }
  return out;
}

const SETUP_PROVIDER_MAX = 7;

const ALLOWED_FIELDS: Record<Operation, Set<string>> = {
  "app.info": new Set([]),
  "system.status": new Set([]),
  "task.create": new Set(["objective", "successCriteria", "context", "constraints", "resources", "requiredOutput", "qualityTarget", "collaboration"]),
  "task.start": new Set(["objective", "successCriteria", "context", "constraints", "resources", "requiredOutput", "qualityTarget", "collaboration"]),
  "task.get": new Set(["taskId"]),
  "task.list": new Set([]),
  "task.traces": new Set(["taskId", "limit"]),
  "agents.monitor": new Set([]),
  "providers.list": new Set([]),
  "models.list": new Set([]),
  "quota.list": new Set([]),
  "accounts.list": new Set([]),
  "account.enable": new Set(["accountResourceId", "enabled"]),
  "capabilities.info": new Set([]),
  "audit.read": new Set(["taskId", "limit"]),
  "memory.read": new Set(["taskId"]),
  "failures.list": new Set([]),
  "doctor.run": new Set(["strict"]),
  "localModels.list": new Set([]),
  "localModels.health": new Set([]),
  "localModels.pull": new Set(["name"]),
  "localModels.pullProgress": new Set(["name"]),
  "localModels.delete": new Set(["name"]),
  "setup.status": new Set([]),
  "setup.connections": new Set(["providers"]),
  "setup.save": new Set(["providers", "skip"]),
  "agent:list": new Set([]),
  "agent:get": new Set(["agentId"]),
  "agent:register": new Set(["id", "name", "description", "role", "model", "skills", "tools", "permissions", "contextWindow", "maxTokens", "temperature", "systemPrompt", "enabled"]),
  "agent:update": new Set(["agentId", "id", "name", "description", "role", "model", "skills", "tools", "permissions", "contextWindow", "maxTokens", "temperature", "systemPrompt", "enabled"]),
  "agent:delete": new Set(["agentId"]),
  "workflow:list": new Set([]),
  "workflow:get": new Set(["workflowId"]),
  "workflow:create": new Set(["name", "description", "steps"]),
  "workflow:execute": new Set(["workflowId"]),
  "workflow:cancel": new Set(["workflowId"]),
  "task:events": new Set(["taskId"]),
  "task:stats": new Set([]),
  "jarvis.getMode": new Set([]),
  "jarvis.switchMode": new Set(["modeId"]),
  "jarvis.listModes": new Set([]),
  "jarvis.getRecommendations": new Set(["taskType", "requiredCapabilities", "privacyLevel", "estimatedTokens"]),
  "jarvis.listMemories": new Set([]),
  "jarvis.addMemory": new Set(["type", "content", "source", "confidence", "scope", "tags"]),
  "jarvis.deleteMemory": new Set(["id"]),
  "jarvis.listLearnings": new Set([]),
  "jarvis.discoverHfModels": new Set(["query"]),
};
