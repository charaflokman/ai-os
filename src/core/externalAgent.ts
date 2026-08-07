import type { AgentInput, AgentResult } from "./agent.ts";
import { redactSecrets } from "./tracing.ts";

export type AgentTrustLevel =
  | "LOCAL_TRUSTED"
  | "LOCAL_RESTRICTED"
  | "EXTERNAL_TRUSTED"
  | "EXTERNAL_RESTRICTED"
  | "UNTRUSTED";

export interface ExternalAgent {
  id: string;
  name: string;
  version: string;
  endpoint: string;
  capabilities: string[];
  skills: string[];
  supportedProtocols: string[];
  authentication: {
    type: "bearer" | "none" | "api_key";
    credentialName?: string;
  };
  trustLevel: AgentTrustLevel;
  permissions?: string[];
}

/**
 * ExternalAgentRegistry — Registry and security manager for non-core, cloud,
 * or remote specialized agents. Enforces safety boundaries, health-probes,
 * and trust metadata.
 */
export class ExternalAgentRegistry {
  private readonly agents = new Map<string, ExternalAgent>();

  register(agent: ExternalAgent): void {
    if (!agent || typeof agent.id !== "string" || !agent.id) {
      throw new Error("ExternalAgentRegistry: Invalid agent descriptor.");
    }
    if (!agent.id.startsWith("ext_")) {
      throw new Error(`Invalid or malformed external agent ID "${agent.id}". Must match prefix ext_`);
    }
    if (this.agents.has(agent.id)) {
      throw new Error(`ExternalAgentRegistry: Agent "${agent.id}" is already registered.`);
    }
    if (typeof agent.endpoint !== "string" || !/^(https:\/\/|http:\/\/127\.0\.0\.1|http:\/\/localhost)/iu.test(agent.endpoint)) {
      throw new Error(`Invalid or insecure endpoint URL "${agent.endpoint}". External agents must run on secure HTTPS or localhost only.`);
    }
    this.agents.set(agent.id, {
      ...agent,
      permissions: agent.permissions ?? [],
    });
  }

  get(id: string): ExternalAgent | undefined {
    const a = this.agents.get(id);
    return a ? { ...a } : undefined;
  }

  list(): ExternalAgent[] {
    return Array.from(this.agents.values()).map((a) => ({ ...a }));
  }

  remove(id: string): boolean {
    return this.agents.delete(id);
  }

  /**
   * Health probe for external agent endpoints with connection timeout.
   */
  async healthCheck(agent: ExternalAgent): Promise<"ONLINE" | "OFFLINE" | "DEGRADED"> {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 2000); // 2 second max timeout

      const res = await fetch(`${agent.endpoint}/health`, {
        method: "GET",
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      if (res.ok) {
        return "ONLINE";
      }
      return "DEGRADED";
    } catch {
      return "OFFLINE";
    }
  }

  /**
   * Safe check evaluating if an external agent is permitted to execute a specific tool or action.
   */
  validatePermission(agent: ExternalAgent, permission: string): boolean {
    // 1. UNTRUSTED external agents are blocked from executing any privileged action
    if (agent.trustLevel === "UNTRUSTED") {
      return false;
    }

    // 2. LOCAL_TRUSTED and EXTERNAL_TRUSTED can execute based on explicitly declared permissions list
    const agentPerms = agent.permissions ?? [];
    if (agentPerms.includes(permission)) {
      return true;
    }

    // 3. Fall-closed: deny if not declared
    return false;
  }
}
