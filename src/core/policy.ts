import type { AccountResource, PolicyStatus, ProviderPolicy } from "./types.ts";

export interface PolicyDecision {
  allowed: boolean;
  requiresHumanApproval: boolean;
  status: PolicyStatus;
  reasons: string[];
}

export class PolicyEngine {
  private readonly policies: ProviderPolicy[];

  constructor(policies: ProviderPolicy[]) {
    this.policies = policies;
  }

  getPolicy(providerId: string): ProviderPolicy | undefined {
    return this.policies.find((policy) => policy.providerId === providerId);
  }

  canUseResource(account: AccountResource, action: "api_call" | "browser_automation" | "account_switching" | "free_quota_use", humanApproved = false): PolicyDecision {
    const policy = this.getPolicy(account.providerId);
    const reasons: string[] = [];

    if (!policy) {
      return {
        allowed: false,
        requiresHumanApproval: true,
        status: "UNKNOWN",
        reasons: [`لا توجد سياسة مسجلة للمزوّد ${account.providerId}.`]
      };
    }

    if (!account.enabled) reasons.push(`المورد ${account.accountResourceId} غير مفعّل.`);
    if (policy.policyStatus === "PROHIBITED" || account.policyStatus === "PROHIBITED") {
      reasons.push("سياسة المزوّد أو الحساب تمنع الاستخدام.");
      return { allowed: false, requiresHumanApproval: false, status: "PROHIBITED", reasons };
    }

    const actionStatus = this.statusForAction(policy, action);
    if (actionStatus === "PROHIBITED") {
      reasons.push(`الإجراء ${action} محظور حسب سياسة المزوّد.`);
      return { allowed: false, requiresHumanApproval: false, status: "PROHIBITED", reasons };
    }

    const unknown = policy.policyStatus === "UNKNOWN" || account.policyStatus === "UNKNOWN" || actionStatus === "UNKNOWN";
    if (unknown && !humanApproved) {
      reasons.push("السياسة غير واضحة، لذلك يجب طلب موافقة بشرية قبل الاستخدام.");
      return { allowed: false, requiresHumanApproval: true, status: "UNKNOWN", reasons };
    }

    if (policy.reviewRequiredBeforeUse && !humanApproved) {
      reasons.push("هذا المزوّد يتطلب مراجعة وموافقة قبل الاستخدام.");
      return { allowed: false, requiresHumanApproval: true, status: policy.policyStatus, reasons };
    }

    if (!account.enabled) {
      return { allowed: false, requiresHumanApproval: false, status: account.policyStatus, reasons };
    }

    return {
      allowed: true,
      requiresHumanApproval: unknown,
      status: unknown ? "UNKNOWN" : policy.policyStatus,
      reasons: reasons.length ? reasons : ["الاستخدام مسموح ضمن قيود Phase 1 mock."]
    };
  }

  private statusForAction(policy: ProviderPolicy, action: "api_call" | "browser_automation" | "account_switching" | "free_quota_use"): PolicyStatus {
    if (action === "api_call") return policy.apiAutomation;
    if (action === "browser_automation") return policy.browserAutomation;
    if (action === "account_switching") return policy.accountSwitching;
    return policy.freeQuotaAccumulation;
  }
}
