import type { AccountResource, CredentialRef, QuotaSnapshot } from "./types.ts";
import { CredentialResolver } from "./credentialResolver.ts";

export class AccountRegistry {
  private readonly accounts = new Map<string, AccountResource>();
  private readonly credentials = new Map<string, CredentialRef>();
  private readonly resolver = new CredentialResolver();
  private readonly listeners = new Set<(account: AccountResource) => void>();

  /**
   * Subscribe to authoritative account updates (enable/disable/quota changes).
   * Returns an unsubscribe function. Subscribers receive defensive copies.
   */
  subscribe(listener: (account: AccountResource) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(account: AccountResource): void {
    const copy = { ...account, quota: account.quota ? { ...account.quota } : null, availableModels: [...account.availableModels] };
    for (const listener of this.listeners) {
      listener(copy);
    }
  }

  register(account: AccountResource, credential?: CredentialRef): void {
    const id = account.accountResourceId;
    if (this.accounts.has(id)) {
      throw new Error(`AccountRegistry: الحساب "${id}" مسجل مسبقًا.`);
    }
    this.accounts.set(id, { ...account, quota: account.quota ? { ...account.quota } : null, availableModels: [...account.availableModels] });
    if (credential) {
      if (credential.accountResourceId !== id) {
        throw new Error(`AccountRegistry: credential accountResourceId "${credential.accountResourceId}" لا يطابق accountResourceId "${id}".`);
      }
      if (credential.providerId !== account.providerId) {
        throw new Error(`AccountRegistry: credential providerId "${credential.providerId}" لا يطابق providerId "${account.providerId}" للحساب "${id}".`);
      }
      this.credentials.set(id, { ...credential });
    }
  }

  unregister(accountResourceId: string): boolean {
    const existed = this.accounts.delete(accountResourceId);
    this.credentials.delete(accountResourceId);
    return existed;
  }

  get(accountResourceId: string): AccountResource | undefined {
    const account = this.accounts.get(accountResourceId);
    if (!account) return undefined;
    return { ...account, quota: account.quota ? { ...account.quota } : null, availableModels: [...account.availableModels] };
  }

  getByProvider(providerId: string): AccountResource[] {
    const results: AccountResource[] = [];
    for (const account of this.accounts.values()) {
      if (account.providerId === providerId) {
        results.push({ ...account, quota: account.quota ? { ...account.quota } : null, availableModels: [...account.availableModels] });
      }
    }
    return results;
  }

  list(): AccountResource[] {
    return Array.from(this.accounts.values()).map((account) => ({
      ...account, quota: account.quota ? { ...account.quota } : null, availableModels: [...account.availableModels],
    }));
  }

  getCredentialRef(accountResourceId: string): CredentialRef | undefined {
    const ref = this.credentials.get(accountResourceId);
    return ref ? { ...ref } : undefined;
  }

  resolveCredential(accountResourceId: string): string | null {
    const ref = this.credentials.get(accountResourceId);
    if (!ref) return null;
    const account = this.accounts.get(accountResourceId);
    if (!account || !account.enabled) return null;
    return this.resolver.resolve(ref);
  }

  hasCredential(accountResourceId: string): boolean {
    return this.resolveCredential(accountResourceId) !== null;
  }

  enable(accountResourceId: string): void {
    const account = this.accounts.get(accountResourceId);
    if (!account) throw new Error(`AccountRegistry: الحساب "${accountResourceId}" غير موجود.`);
    const updated = { ...account, enabled: true };
    this.accounts.set(accountResourceId, updated);
    this.notify(updated);
  }

  disable(accountResourceId: string): void {
    const account = this.accounts.get(accountResourceId);
    if (!account) throw new Error(`AccountRegistry: الحساب "${accountResourceId}" غير موجود.`);
    const updated = { ...account, enabled: false };
    this.accounts.set(accountResourceId, updated);
    this.notify(updated);
  }

  updateQuota(accountResourceId: string, quota: QuotaSnapshot): AccountResource | undefined {
    const account = this.accounts.get(accountResourceId);
    if (!account) return undefined;
    const updated = { ...account, quota: { ...quota } };
    this.accounts.set(accountResourceId, updated);
    this.notify(updated);
    return { ...updated, availableModels: [...updated.availableModels] };
  }

  get size(): number {
    return this.accounts.size;
  }
}
