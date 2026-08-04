import type { ProviderAdapter } from "../providers/types.ts";

export class ProviderRegistry {
  private readonly providers = new Map<string, ProviderAdapter>();

  register(provider: ProviderAdapter): void {
    if (this.providers.has(provider.providerId)) {
      throw new Error(`ProviderRegistry: المزوّد "${provider.providerId}" مسجل مسبقًا.`);
    }
    this.providers.set(provider.providerId, provider);
  }

  unregister(providerId: string): boolean {
    return this.providers.delete(providerId);
  }

  get(providerId: string): ProviderAdapter | undefined {
    return this.providers.get(providerId);
  }

  list(): ProviderAdapter[] {
    return Array.from(this.providers.values());
  }

  has(providerId: string): boolean {
    return this.providers.has(providerId);
  }

  get size(): number {
    return this.providers.size;
  }
}
