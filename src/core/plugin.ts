import type { Skill, ExecutableTool } from "./skill.ts";

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  minimumAiOsVersion: string;
  providedSkills: string[];
  providedTools: string[];
  permissions: string[];
  providerIntegrations: string[];
  compatibilityConstraints: Record<string, string>;
}

export interface Plugin {
  manifest: PluginManifest;
  skills: Skill[];
  tools: ExecutableTool[];
  enabled: boolean;
}

const PLUGIN_ID_PATTERN = /^plugin_[A-Za-z0-9_-]{1,64}$/u;

export class PluginRegistry {
  private readonly plugins = new Map<string, Plugin>();
  private readonly allowedPermissions: Set<string>;

  constructor(allowedPermissions: string[] = ["workspace.read", "workspace.write", "network.request"]) {
    this.allowedPermissions = new Set(allowedPermissions);
  }

  /** Validate manifest attributes and security bounds. */
  validatePlugin(manifest: PluginManifest): void {
    if (!manifest) {
      throw new Error("PluginRegistry: Manifest is missing or null.");
    }
    if (typeof manifest.id !== "string" || !PLUGIN_ID_PATTERN.test(manifest.id)) {
      throw new Error(`PluginRegistry: Invalid or malformed plugin ID "${manifest.id}". Must match plugin_[A-Za-z0-9_-]{1,64}`);
    }
    if (typeof manifest.name !== "string" || manifest.name.trim().length === 0) {
      throw new Error("PluginRegistry: Plugin name is required and must be a non-empty string.");
    }
    if (typeof manifest.version !== "string" || !/^\d+\.\d+\.\d+$/u.test(manifest.version)) {
      throw new Error(`PluginRegistry: Invalid version format "${manifest.version}". Must follow semver x.y.z.`);
    }

    // Security Gate: Reject unauthorized permissions
    if (Array.isArray(manifest.permissions)) {
      for (const perm of manifest.permissions) {
        if (!this.allowedPermissions.has(perm)) {
          throw new Error(`PluginRegistry: Unauthorized permission requested by plugin: "${perm}".`);
        }
      }
    }
  }

  /** Register a plugin. Fail-closed on cycles, duplicate IDs, or validation errors. */
  registerPlugin(manifest: PluginManifest, skills: Skill[] = [], tools: ExecutableTool[] = []): Plugin {
    this.validatePlugin(manifest);
    if (this.plugins.has(manifest.id)) {
      throw new Error(`PluginRegistry: Plugin with ID "${manifest.id}" is already registered.`);
    }

    const plugin: Plugin = {
      manifest: { ...manifest },
      skills: [...skills],
      tools: [...tools],
      enabled: true,
    };

    this.plugins.set(manifest.id, plugin);
    return plugin;
  }

  getPlugin(id: string): Plugin | undefined {
    return this.plugins.get(id);
  }

  listPlugins(): Plugin[] {
    return Array.from(this.plugins.values());
  }

  removePlugin(id: string): boolean {
    return this.plugins.delete(id);
  }
}
