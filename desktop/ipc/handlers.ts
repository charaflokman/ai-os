/**
 * AI OS Desktop — IPC dispatch table (pure).
 *
 * Maps an operation name to a service call. This module is pure (no Electron
 * imports) so validation and error classification are testable headlessly.
 * The Electron main process wires ipcMain.handle to dispatch().
 */

import { AppError, classifyError, OPERATIONS, type Operation } from "./contracts.ts";
import { validateParams } from "./validate.ts";
import type { DesktopService } from "../service/appService.ts";

export interface DispatchResult {
  ok: true;
  operation: Operation;
  data: unknown;
}

export interface DispatchFailure {
  ok: false;
  operation: Operation;
  error: { code: string; message: string };
}

export type DispatchOutcome = DispatchResult | DispatchFailure;

export async function dispatch(service: DesktopService, operation: Operation, rawParams: unknown): Promise<DispatchOutcome> {
  let params: Record<string, unknown>;
  try {
    params = validateParams(operation, rawParams);
  } catch (error) {
    const appError = error instanceof AppError ? error : new AppError("VALIDATION_FAILED", String(error));
    return { ok: false, operation, error: { code: appError.code, message: appError.message } };
  }

  try {
    switch (operation) {
      case "app.info":
        return { ok: true, operation, data: await service.getAppInfo() };
      case "system.status":
        return { ok: true, operation, data: await service.getSystemStatus() };
      case "task.create":
        return { ok: true, operation, data: await service.createTask(params) };
      case "task.start":
        return { ok: true, operation, data: await service.startTask(params) };
      case "task.get":
        return { ok: true, operation, data: await service.getTask(params.taskId as string) };
      case "task.list":
        return { ok: true, operation, data: await service.listTasks() };
      case "task.traces":
        return { ok: true, operation, data: await service.readTraces(params.taskId as string, params.limit as number) };
      case "agents.monitor":
        return { ok: true, operation, data: await service.monitorAgents() };
      case "providers.list":
        return { ok: true, operation, data: await service.listProviders() };
      case "models.list":
        return { ok: true, operation, data: await service.listModels() };
      case "quota.list":
        return { ok: true, operation, data: await service.listQuota() };
      case "accounts.list":
        return { ok: true, operation, data: await service.listAccounts() };
      case "account.enable":
        return { ok: true, operation, data: await service.setAccountEnabled(params.accountResourceId as string, params.enabled === true) };
      case "capabilities.info":
        return { ok: true, operation, data: await service.getCapabilities() };
      case "audit.read":
        return { ok: true, operation, data: await service.readAudit((params.taskId as string | undefined) ?? null, params.limit as number) };
      case "memory.read":
        return { ok: true, operation, data: await service.readMemory(params.taskId as string) };
      case "failures.list":
        return { ok: true, operation, data: await service.listFailures() };
      case "doctor.run":
        return { ok: true, operation, data: await service.runDoctor(params.strict === true) };
      case "localModels.list":
        return { ok: true, operation, data: await service.listLocalModels() };
      case "localModels.health":
        return { ok: true, operation, data: await service.localModelHealth() };
      case "localModels.pull":
        return { ok: true, operation, data: await service.pullLocalModel(params.name as string) };
      case "localModels.pullProgress":
        return { ok: true, operation, data: await service.pullLocalModelProgress(params.name as string) };
      case "localModels.delete":
        return { ok: true, operation, data: await service.deleteLocalModel(params.name as string) };
      case "setup.status":
        return { ok: true, operation, data: await service.setupStatus() };
      case "setup.connections":
        return { ok: true, operation, data: await service.setupConnections(params.providers as Array<{ providerId: string; apiKey: string }>) };
      case "setup.save":
        return { ok: true, operation, data: await service.setupSave(params.providers as Array<{ providerId: string; apiKey: string }>, params.skip === true) };
      case "agent:list":
        return { ok: true, operation, data: await service.listAgents() };
      case "agent:get":
        return { ok: true, operation, data: await service.getAgent(params.agentId as string) };
      case "agent:register":
        return { ok: true, operation, data: await service.registerAgent(params) };
      case "agent:update":
        return { ok: true, operation, data: await service.updateAgent(params.agentId as string, params) };
      case "agent:delete":
        return { ok: true, operation, data: await service.deleteAgent(params.agentId as string) };
      case "workflow:list":
        return { ok: true, operation, data: await service.listWorkflows() };
      case "workflow:get":
        return { ok: true, operation, data: await service.getWorkflow(params.workflowId as string) };
      case "workflow:create":
        return { ok: true, operation, data: await service.createWorkflow(params) };
      case "workflow:execute":
        return { ok: true, operation, data: await service.executeWorkflow(params.workflowId as string) };
      case "workflow:cancel":
        return { ok: true, operation, data: await service.cancelWorkflow(params.workflowId as string) };
      case "task:events":
        return { ok: true, operation, data: await service.taskEvents((params.taskId as string | undefined) ?? null) };
      case "task:stats":
        return { ok: true, operation, data: await service.taskStats() };
      case "jarvis.getMode":
        return { ok: true, operation, data: await service.getJarvisMode() };
      case "jarvis.switchMode":
        return { ok: true, operation, data: await service.switchJarvisMode(params.modeId as string) };
      case "jarvis.listModes":
        return { ok: true, operation, data: await service.listJarvisModes() };
      case "jarvis.getRecommendations":
        return { ok: true, operation, data: await service.getJarvisRecommendations(params) };
      case "jarvis.listMemories":
        return { ok: true, operation, data: await service.listJarvisMemories() };
      case "jarvis.addMemory":
        return { ok: true, operation, data: await service.addJarvisMemory(params) };
      case "jarvis.deleteMemory":
        return { ok: true, operation, data: await service.deleteJarvisMemory(params.id as string) };
      case "jarvis.listLearnings":
        return { ok: true, operation, data: await service.listJarvisLearnings() };
      case "jarvis.discoverHfModels":
        return { ok: true, operation, data: await service.discoverHfModels((params.query as string | undefined) ?? "") };
      default:
        return { ok: false, operation, error: { code: "VALIDATION_FAILED", message: `unsupported operation: ${operation}` } };
    }
  } catch (error) {
    const appError = error instanceof AppError ? error : classifyError(error, "INTERNAL");
    return { ok: false, operation, error: { code: appError.code, message: appError.message } };
  }
}

/**
 * Parse the raw payload received on the IPC channel. Single source of truth
 * for the allowlist (OPERATIONS): rejects unknown operations, non-object
 * payloads and array payloads before dispatch is reached.
 */
export function parseInvokePayload(payload: unknown): { operation: Operation; params: unknown } | null {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
  const operation = (payload as { operation?: unknown }).operation;
  if (typeof operation !== "string") return null;
  if (!OPERATIONS.includes(operation as Operation)) return null;
  return { operation: operation as Operation, params: (payload as { params?: unknown }).params };
}

/** The single channel name used for all operations. */
export const IPC_CHANNEL = "aios:invoke";
