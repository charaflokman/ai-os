/**
 * AI OS Desktop — preload (the only renderer-visible surface).
 *
 * CommonJS, required because sandboxed preloads run in a limited CJS
 * context. Exposes exactly one frozen object with an explicit allowlist of
 * methods. No generic invoke/send passthrough, no Node APIs beyond the
 * sandbox polyfill, no filesystem, no shell. contextIsolation: true,
 * sandbox: true.
 */

const { contextBridge, ipcRenderer } = require("electron");

const IPC_CHANNEL = "aios:invoke";

async function invoke(operation, params) {
  const result = await ipcRenderer.invoke(IPC_CHANNEL, { operation, params });
  if (!result || typeof result !== "object" || typeof result.ok !== "boolean") {
    throw new Error("invalid response from application layer");
  }
  if (!result.ok) {
    const error = new Error(result.error && result.error.message ? result.error.message : "operation failed");
    error.code = result.error && result.error.code ? result.error.code : "UNKNOWN";
    throw error;
  }
  return result.data;
}

const api = Object.freeze({
  appInfo: () => invoke("app.info"),
  systemStatus: () => invoke("system.status"),
  createTask: (params) => invoke("task.create", params),
  startTask: (params) => invoke("task.start", params),
  getTask: (taskId) => invoke("task.get", { taskId }),
  listTasks: () => invoke("task.list"),
  readTraces: (taskId, limit) => invoke("task.traces", { taskId, limit }),
  monitorAgents: () => invoke("agents.monitor"),
  listProviders: () => invoke("providers.list"),
  listModels: () => invoke("models.list"),
  listQuota: () => invoke("quota.list"),
  listAccounts: () => invoke("accounts.list"),
  setAccountEnabled: (accountResourceId, enabled) => invoke("account.enable", { accountResourceId, enabled }),
  capabilitiesInfo: () => invoke("capabilities.info"),
  readAudit: (params) => invoke("audit.read", params),
  readMemory: (taskId) => invoke("memory.read", { taskId }),
  listFailures: () => invoke("failures.list"),
  runDoctor: (strict) => invoke("doctor.run", { strict }),
  listLocalModels: () => invoke("localModels.list"),
  localModelHealth: () => invoke("localModels.health"),
  pullLocalModel: (name) => invoke("localModels.pull", { name }),
  pullLocalModelProgress: (name) => invoke("localModels.pullProgress", { name }),
  deleteLocalModel: (name) => invoke("localModels.delete", { name }),
  setupStatus: () => invoke("setup.status"),
  setupConnections: (providers) => invoke("setup.connections", { providers }),
  setupSave: (providers, options) => invoke("setup.save", { providers, skip: !!(options && options.skip) }),
  listAgents: () => invoke("agent:list"),
  getAgent: (agentId) => invoke("agent:get", { agentId }),
  registerAgent: (input) => invoke("agent:register", input),
  updateAgent: (agentId, patch) => invoke("agent:update", { agentId, ...patch }),
  deleteAgent: (agentId) => invoke("agent:delete", { agentId }),
  listWorkflows: () => invoke("workflow:list"),
  getWorkflow: (workflowId) => invoke("workflow:get", { workflowId }),
  createWorkflow: (input) => invoke("workflow:create", input),
  executeWorkflow: (workflowId) => invoke("workflow:execute", { workflowId }),
  cancelWorkflow: (workflowId) => invoke("workflow:cancel", { workflowId }),
  taskEvents: (taskId) => invoke("task:events", taskId ? { taskId } : {}),
  taskStats: () => invoke("task:stats"),
});

contextBridge.exposeInMainWorld("aios", api);
