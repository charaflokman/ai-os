#!/usr/bin/env node
import process from "node:process";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { createPhase1System, createPhase2System, createPhase2SystemWithAccounts } from "../core/system.ts";
import { runDoctor, renderDoctor } from "../core/doctor.ts";
import { HumanInterfaceAgent } from "../core/reporting.ts";
import { redactSecrets } from "../core/tracing.ts";
import { DEFAULT_WORKSPACE_ROOT, ACTIVE_TASK_GRACE_MS, cleanStaleTasks, formatBytes, workspaceStats, interruptedTaskScan } from "../core/workspace.ts";
import { statusReport, deriveTaskStatus, correlationKey, STATUS_JSON_SCHEMA_VERSION, STATUS_JSON_MAX_TASKS } from "../core/ops.ts";
import { runLiveVerification, renderVerifyReport } from "../core/liveVerify.ts";
import { AiAccountManager, OFFICIAL_AUTH_FACTS, EXTRA_ACCOUNT_ENV_SUFFIX } from "../core/accountManager.ts";
import { AiConnectionManager } from "../core/connectionManager.ts";
import { CONNECTION_STATE_LABELS } from "../core/connectionManager.ts";
import type { OAuthAccountSpec } from "../core/system.ts";
import { GeminiOAuthProvider } from "../providers/gemini/geminiOAuthProvider.ts";
import { OpenRouterProvider } from "../providers/openrouter/openrouterProvider.ts";
import { GoogleIdentityClient, GOOGLE_OAUTH_CLIENT_ID_ENV } from "../core/identity.ts";
import { pricingTierFor, providerPricingFact, PRICING_TIER_LABELS } from "../core/pricing.ts";
import type { ProviderAdapter } from "../providers/types.ts";
import type { TaskState } from "../core/types.ts";

type BuiltSystem = ReturnType<typeof createPhase2System>;

async function buildSystem(phase: "phase1" | "phase2"): Promise<{ system: BuiltSystem; manager: AiAccountManager; connection: AiConnectionManager }> {
  const manager = new AiAccountManager(process.cwd(), {});
  if (phase === "phase1") return { system: createPhase1System(), manager, connection: new AiConnectionManager(process.cwd(), manager) };
  const connection = new AiConnectionManager(process.cwd(), manager);
  await manager.load();
  await connection.load();
  const extraAccounts = manager.registrations
    .filter((r) => r.envName)
    .map((r) => ({
      providerId: r.providerId,
      accountResourceId: r.accountResourceId,
      accountIdentifier: r.accountIdentifier,
      envName: r.envName!,
      enabled: r.enabled,
      registeredAt: r.registeredAt ?? new Date().toISOString(),
    }));
  const oauthAccounts: OAuthAccountSpec[] = [];
  for (const registration of manager.listRegistrations()) {
    if (registration.credentialKind !== "secret_store") continue;
    const tokenProvider = await connection.tokenProviderFor(registration.accountResourceId);
    if (!tokenProvider) continue;
    oauthAccounts.push({
      providerId: registration.providerId,
      accountResourceId: registration.accountResourceId,
      accountIdentifier: registration.accountIdentifier,
      enabled: registration.enabled,
      registeredAt: registration.registeredAt ?? new Date().toISOString(),
      makeProvider: (account) => {
        if (registration.providerId === "gemini") {
          return new GeminiOAuthProvider(account.providerId, account, tokenProvider, account.availableModels);
        }
        if (registration.providerId === "openrouter") {
          return new OpenRouterProvider(account.providerId, null, account, account.availableModels, fetch, "https://openrouter.ai/api/v1", tokenProvider);
        }
        throw new Error(`unsupported_oauth_provider:${registration.providerId}`);
      },
    });
  }
  const system = createPhase2SystemWithAccounts(process.cwd(), { extraAccounts, oauthAccounts, accountGate: manager.routerGate() });
  manager.applyEnabled(system.accountRegistry);
  return { system, manager, connection };
}

async function main(): Promise<void> {
  const [command = "start", ...args] = process.argv.slice(2);
  const phase = args.includes("--phase2") || args.includes("--phase-2") ? "phase2" : "phase1";
  const identity = new GoogleIdentityClient(process.cwd());
  const built = await buildSystem(phase);
  const system = built.system;
  const ui = new HumanInterfaceAgent();

  if (command === "doctor") {
    const checks = await runDoctor(process.cwd(), { strict: args.includes("--strict") });
    console.log(renderDoctor(checks));
    process.exitCode = checks.every((check) => check.ok) ? 0 : 1;
    return;
  }

  if (command === "login") {
    try {
      const result = await identity.login();
      console.log(`تم تسجيل الدخول عبر Google (${result.identity.email ?? result.identity.googleSub}).`);
      console.log(`تخزين التوكن: ${result.storage === "dpapi" ? "Windows DPAPI (محمي)" : result.storage === "memory" ? "الذاكرة فقط — الجلسة تنتهي عند إغلاق التطبيق (DPAPI غير متاح)" : "غير متاح"}.`);
    } catch (error) {
      console.log(`فشل تسجيل الدخول: ${redactSecrets(error instanceof Error ? error.message : String(error))}`);
      if (error instanceof Error && error.message.includes("not_configured")) {
        console.log(`المطلوب: متغير البيئة ${GOOGLE_OAUTH_CLIENT_ID_ENV} (وحساب تطبيق OAuth مع redirect إلى 127.0.0.1).`);
      }
      process.exitCode = 1;
    }
    return;
  }

  if (command === "logout") {
    await identity.logout();
    console.log("تم تسجيل الخروج وحذف الهوية المحلية.");
    return;
  }

  if (command === "identity") {
    const status = await identity.currentStatus();
    console.log(status.configured
      ? `Google OAuth: مُهيّأ (${GOOGLE_OAUTH_CLIENT_ID_ENV}).`
      : `Google OAuth: غير مُهيّأ (ناقص: ${status.missingConfig.join("، ")}).`);
    if (status.identity) {
      console.log(`الهوية: ${status.identity.email ?? status.identity.googleSub}${status.identity.name ? ` (${status.identity.name})` : ""}.`);
    } else {
      console.log("الهوية: لا يوجد حساب مسجل دخوله.");
    }
    const sessionLabel = status.session === "active" ? "نشطة (توكن في الذاكرة)"
      : status.session === "refreshable" ? "قابلة للتجديد (refresh token مخزن)"
      : status.session === "expired" ? "منتهية"
      : "لا جلسة";
    console.log(`الجلسة: ${sessionLabel}. تخزين refresh: ${status.refreshStorage === "dpapi" ? "DPAPI" : status.refreshStorage === "memory" ? "ذاكرة فقط" : "غير متاح"}.`);
    return;
  }

  if (command === "accounts") {
    const sub = args.find((arg) => !arg.startsWith("--")) ?? "list";
    const positional = args.filter((arg) => !arg.startsWith("--")).slice(1);
    const accountSystem = await buildSystem(phase);
    if (sub === "list") {
      let printed = 0;
      for (const provider of accountSystem.system.providers) {
        const account = provider.getAccount();
        if (provider.providerId.startsWith("mock-")) continue;
        if (accountSystem.manager.registrations.some((r) => r.accountResourceId === account.accountResourceId)) continue;
        const quota = provider.getQuota();
        const views = accountSystem.manager.viewsForProvider(provider.providerId, account, quota.source === "UNKNOWN" ? null : {
          source: quota.source === "API_HEADERS" ? "api" : "local",
          rpmRemaining: quota.remaining ?? null,
          tpmRemaining: quota.tokensRemaining ?? null,
        });
        for (const view of views) {
          printed++;
          console.log(`- ${view.providerId}/${view.accountResourceId}: ${view.accountIdentifier} — المصادقة ${view.authenticationMethod}${view.authKind !== view.authenticationMethod ? ` (${view.authKind})` : ""}. ` +
            `${view.enabled ? "مفعّل" : "معطّل"}. ${view.credentialPresent ? "المفتاح موجود (لا يُطبع)" : "لا يوجد مفتاح"}. ` +
            `الصحة: ${view.health}. التصنيف المالي: ${view.pricingTier}. ${view.official ? "رسمي" : "غير رسمي"}.${view.registeredAt ? ` مسجل ${view.registeredAt}` : ""}`);
        }
      }
      if (printed === 0) console.log("لا توجد حسابات قابلة للإدارة (يتطلب --phase2).");
      return;
    }
    if (phase === "phase1") {
      console.log("إدارة الحسابات تتطلب Phase 2. أعد الأمر مع --phase2.");
      process.exitCode = 1;
      return;
    }
    if (sub === "register") {
      const providerId = positional[0];
      const envName = positional[1];
      const label = positional.slice(2).join(" ");
      if (!providerId || !envName) {
        console.log(`الاستخدام: accounts register <provider> <ENV_NAME> [التسمية]\nالمتاح: ${Object.entries(OFFICIAL_AUTH_FACTS).filter(([, f]) => f.multipleAccounts).map(([id]) => id).join("، ")}`);
        process.exitCode = 1;
        return;
      }
      if (envName.includes(EXTRA_ACCOUNT_ENV_SUFFIX)) {
        console.log(`ممنوع: ${EXTRA_ACCOUNT_ENV_SUFFIX} محجوز داخل النظام. استخدم صيغة <BASE>_API_KEY_<LABEL> (مثل ${envName.toUpperCase().includes("_API_KEY_") ? envName : providerId.toUpperCase() + "_API_KEY_" + envName}).`);
        process.exitCode = 1;
        return;
      }
      try {
        const registration = await accountSystem.manager.register({ providerId, accountIdentifier: label || undefined, envName });
        console.log(`تم تسجيل الحساب ${registration.accountResourceId} (${registration.envName}).`);
        console.log(`متغير البيئة ${registration.envName} الآن مسؤول عن هذا الحساب. أعد تشغيل أي مهمة لتحديث التوجيه.`);
      } catch (error) {
        console.log(`فشل التسجيل: ${redactSecrets(error instanceof Error ? error.message : String(error))}`);
        process.exitCode = 1;
      }
      return;
    }
    if (sub === "disable" || sub === "enable") {
      const accountResourceId = positional[0];
      if (!accountResourceId) {
        console.log(`الاستخدام: accounts ${sub} <accountResourceId>`);
        process.exitCode = 1;
        return;
      }
      try {
        await accountSystem.manager.setEnabled(accountResourceId, sub === "enable");
        console.log(`تم ${sub === "enable" ? "تفعيل" : "تعطيل"} ${accountResourceId}.`);
      } catch (error) {
        console.log(`فشل: ${redactSecrets(error instanceof Error ? error.message : String(error))}`);
        process.exitCode = 1;
      }
      return;
    }
    if (sub === "unregister") {
      const accountResourceId = positional[0];
      if (!accountResourceId) {
        console.log("الاستخدام: accounts unregister <accountResourceId>");
        process.exitCode = 1;
        return;
      }
      try {
        await accountSystem.manager.unregister(accountResourceId);
        console.log(`تم إلغاء تسجيل ${accountResourceId}.`);
      } catch (error) {
        console.log(`فشل: ${redactSecrets(error instanceof Error ? error.message : String(error))}`);
        process.exitCode = 1;
      }
      return;
    }
    if (sub === "connect") {
      const providerId = positional[0]?.toLowerCase();
      if (!providerId) {
        console.log(`الاستخدام: accounts connect <provider>\nالمتاح (OAuth رسمي): ${accountSystem.connection.oauthAvailableProviders.join("، ")} — أو local (Ollama).`);
        process.exitCode = 1;
        return;
      }
      try {
        const result = await accountSystem.connection.connect(providerId);
        console.log(`تم الاتصال: ${result.providerId}/${result.accountResourceId} (${result.accountIdentifier}).`);
        console.log(`المصادقة: ${result.authMethod}. التخزين: ${result.storage === "dpapi" ? "Windows DPAPI (محمي)" : result.storage === "memory" ? "الذاكرة فقط — جلسة مؤقتة (DPAPI غير متاح)" : "لا تخزين"}.`);
        console.log(`ملاحظة: ${result.note}`);
        console.log("أعد تشغيل أي مهمة لتحديث التوجيه. لا تُطبع أي بيانات اعتماد.");
      } catch (error) {
        console.log(`فشل الاتصال: ${redactSecrets(error instanceof Error ? error.message : String(error))}`);
        if (error instanceof Error && error.message.includes("oauth_config:not_configured")) {
          console.log("المطلوب: متغير البيئة GEMINI_OAUTH_CLIENT_ID (أو GOOGLE_OAUTH_CLIENT_ID) لمشروع Google Cloud مع تفعيل Generative Language API.");
        }
        if (error instanceof Error && error.message.includes("provider_oauth_unavailable")) {
          console.log("لا يوجد OAuth رسمي لهذا المزوّد — الطريقة الرسمية هي مفتاح API (accounts register).");
        }
        process.exitCode = 1;
      }
      return;
    }
    if (sub === "disconnect") {
      const accountResourceId = positional[0];
      if (!accountResourceId) {
        console.log("الاستخدام: accounts disconnect <accountResourceId>");
        process.exitCode = 1;
        return;
      }
      try {
        const result = await accountSystem.connection.disconnect(accountResourceId);
        const revokeNote = result.revoked
          ? "تم إبطال التوكن رسميًا عند Google."
          : "لا توجد واجهة إبطال رسمية عند OpenRouter — ألغِ المفتاح يدويًا من openrouter.ai/keys (قيود رسمية موثقة).";
        console.log(`تم فصل ${result.providerId}/${accountResourceId}. ${revokeNote}`);
      } catch (error) {
        console.log(`فشل الفصل: ${redactSecrets(error instanceof Error ? error.message : String(error))}`);
        process.exitCode = 1;
      }
      return;
    }
    if (sub === "verify" || sub === "status") {
      const providerId = positional[0]?.toLowerCase();
      try {
        const views = sub === "verify"
          ? await accountSystem.connection.verify(providerId ?? "", undefined)
          : await accountSystem.connection.status(providerId);
        if (views.length === 0) {
          console.log("لا توجد حسابات متاحة (يتطلب --phase2).");
          process.exitCode = 1;
          return;
        }
        for (const view of views) {
          const label = CONNECTION_STATE_LABELS[view.status];
          const auth = view.authMethod === "oauth" ? "OAuth رسمي"
            : view.authMethod === "local" ? "محلي"
            : `مفتاح API${view.oauthAvailable ? " (بديل OAuth رسمي متاح)" : ""}`;
          const quota = view.quota
            ? `الحصة: ${view.quota.source}`
            : "";
          console.log(`- ${view.providerId}/${view.accountResourceId}: ${label} — ${auth}${view.enabled ? "" : " [معطّل]"}. ${view.statusReason}${quota ? ` ${quota}.` : ""}`);
          if (view.pricingTier) console.log(`    التصنيف المالي: ${view.pricingTier}${view.multipleAccounts ? "؛ يدعم حسابات متعددة" : ""}.`);
        }
      } catch (error) {
        console.log(`فشل: ${redactSecrets(error instanceof Error ? error.message : String(error))}`);
        process.exitCode = 1;
      }
      return;
    }
    console.log(`أمر غير معروف: accounts ${sub}. المتاح: list، status، register، connect، disconnect، disable، enable، unregister، verify.`);
    process.exitCode = 1;
    return;
  }

  if (command === "verify") {
    if (phase === "phase1") {
      console.log("التحقق الحي يتطلب Phase 2 (المزودون الحقيقيون). أعد الأمر مع --phase2.");
      process.exitCode = 1;
      return;
    }
    const realProviders = system.providers.filter(
      (provider: ProviderAdapter) => provider.getAccount().authenticationMethod !== "mock"
    );
    const report = await runLiveVerification(realProviders);
    if (args.includes("--json")) {
      console.log(JSON.stringify(report));
    } else {
      console.log(renderVerifyReport(report));
    }
    process.exitCode = report.summary.fail > 0 ? 1 : 0;
    return;
  }

  if (command === "start") {
    console.log(`AI OS جاهز للعمل محليًا.\nالطور: ${phase === "phase2" ? "Phase 2 (Mock + مزودون حقيقيون)" : "Phase 1 (Mock Providers)"}.\nالأوامر المتاحة: doctor، task، status، providers، models، quota، clean، verify، identity، login، logout، accounts.\nتنبيه: ${phase === "phase1" ? "Phase 1 يقتصر على المزودين الوهميين (Mock Providers) فقط." : "Gemini والمزودون الحقيقيون يتطلبون مفاتيح البيئة ومراجعة السياسة قبل الاستخدام."}`);
    return;
  }

  if (command === "providers") {
    const built = await buildSystem(phase);
    const system = built.system;
    console.log(`المزودون المسجلون (${system.providers.length}):`);
    for (const provider of system.providers) {
      const account = provider.getAccount();
      const policy = system.policyEngine.getPolicy(provider.providerId);
      const kind = provider.providerId.startsWith("mock-") ? "وهمي" : "حقيقي";
      const auth = account.authenticationMethod === "local" ? "محلي"
        : account.authenticationMethod === "api_key" ? "مفتاح API"
        : account.authenticationMethod;
      const policyStatus = !policy ? "غير مسجلة"
        : policy.policyStatus === "ALLOWED" ? "مسموح"
        : policy.policyStatus === "PROHIBITED" ? "محظور"
        : "غير واضحة (تتطلب موافقة بشرية)";
      const credential = account.authenticationMethod === "local"
        ? "لا يتطلب مفتاحاً"
        : system.accountRegistry.hasCredential(account.accountResourceId)
          ? "المفتاح متاح (غير مطبوع)"
          : "لا يوجد مفتاح";
      console.log(`- ${provider.providerId} (${kind}): المصادقة ${auth}. السياسة: ${policyStatus}. ${credential}. الحالة: ${account.enabled ? "مفعّل" : "معطّل"}. نماذج: ${provider.listModels().length}.`);
    }
    return;
  }

  if (command === "models") {
    const built = await buildSystem(phase);
    const system = built.system;
    const pricingMode = args.includes("--pricing");
    const models = system.modelRegistry.getAll();
    console.log(`النماذج المسجلة (${models.length}):`);
    for (const model of models) {
      if (pricingMode) {
        const providerKind = model.metadata.providerKind as string;
        const fact = providerPricingFact(providerKind, model.providerId);
        const tier = pricingTierFor(model.modelId, providerKind, model.providerId);
        const cost = model.inputCost > 0 || model.outputCost > 0
          ? `دخل $${model.inputCost}/M — مخرج $${model.outputCost}/M.`
          : "لا توجد بيانات أسعار موثقة.";
        console.log(`- ${model.modelId} [${model.providerId}]: التصنيف المالي ${PRICING_TIER_LABELS[tier]}${fact.official ? " (رسمي)" : ""}. ${cost}`);
        continue;
      }
      const caps = [
        model.capabilities.tool_calling ? "أدوات" : null,
        model.capabilities.coding ? "برمجة" : null,
        model.capabilities.vision ? "رؤية" : null,
        model.capabilities.structured_output ? "مخرجات منظمة" : null,
      ].filter(Boolean).join("، ");
      console.log(`- ${model.modelId} [${model.providerId}]: سياق ${model.contextWindow.toLocaleString("en-US")} توكن. ${caps ? `قدرات: ${caps}.` : ""} الجودة: ${(model.metadata.qualityScore as number).toFixed(2)}.`);
    }
    return;
  }

  if (command === "quota") {
    const built = await buildSystem(phase);
    const system = built.system;
    console.log("حالة الحصص لكل مزود:");
    for (const provider of system.providers) {
      const account = provider.getAccount();
      const quota = provider.getQuota();
      if (quota.source === "UNKNOWN") {
        console.log(`- ${provider.providerId}: غير معروفة (لا يتم اختراع أرقام حصص).`);
        continue;
      }
      const remaining = quota.remaining !== undefined ? quota.remaining.toLocaleString("en-US") : "غير محدد";
      const limit = quota.limit !== undefined ? quota.limit.toLocaleString("en-US") : "غير محدد";
      console.log(`- ${provider.providerId}: متبقي ${remaining} ${quota.unit ?? ""} من ${limit} (المصدر: ${quota.source}).`);
    }
    return;
  }

  if (command === "task") {
    const objective = args.join(" ").trim();
    if (!objective) {
      console.log("يرجى كتابة وصف المهمة بعد الأمر. مثال:\nnode src/cli/index.ts task \"لخص هذا التقرير\"");
      process.exitCode = 1;
      return;
    }

    const intake = system.intake.createMission({ objective });
    if (!intake.complete || !intake.mission) {
      console.log("يحتاج النظام إلى إجابات توضيحية قبل البدء:");
      for (const question of intake.questions) console.log(`- ${question}`);
      process.exitCode = 1;
      return;
    }

    const result = await system.master.executeMission({ objective });
    if (result.execution) {
      console.log(ui.renderStatus("normal", result.execution.state));
      if (result.execution.report) {
        console.log(`\n${ui.renderReport(result.execution.report, "normal")}`);
      }
      if (result.execution.state.status === "failed" || result.execution.state.status === "blocked") {
        process.exitCode = 1;
      }
    }
    return;
  }

  if (command === "status") {
    const targetTaskId = args.find((arg) => !arg.startsWith("--"))?.trim();
    const jsonMode = args.includes("--json");
    if (targetTaskId) {
      const exists = await system.stateStore.exists(targetTaskId);
      if (!exists) {
        if (jsonMode) {
          console.log(JSON.stringify({ schemaVersion: STATUS_JSON_SCHEMA_VERSION, generatedAt: new Date().toISOString(), taskId: targetTaskId, found: false }));
        } else {
          console.log(`المهمة ${targetTaskId} غير موجودة.`);
        }
        process.exitCode = 1;
        return;
      }
      let state = null;
      try {
        state = await system.stateStore.loadState(targetTaskId);
      } catch {
        if (jsonMode) {
          console.log(JSON.stringify({ schemaVersion: STATUS_JSON_SCHEMA_VERSION, generatedAt: new Date().toISOString(), taskId: targetTaskId, corrupted: true }));
        } else {
          console.log(redactSecrets(`خطأ: المهمة ${targetTaskId}: حالة غير قابلة للقراءة (تالفة) [corrupted_json_file].`));
        }
        process.exitCode = 1;
      }
      const plan = await system.stateStore.loadPlan(targetTaskId).catch(() => undefined);
      if (state) {
        if (jsonMode) {
          console.log(JSON.stringify({
            schemaVersion: STATUS_JSON_SCHEMA_VERSION,
            generatedAt: new Date().toISOString(),
            taskId: targetTaskId,
            correlationKey: correlationKey(targetTaskId, state.currentNodeId ?? "", state.updatedAt),
            derived: deriveTaskStatus(state),
            warnings: state.warnings ?? [],
            reliability: await reliabilitySummary(system, targetTaskId),
          }));
        } else {
          console.log(ui.renderStatus("advanced", state, plan));
          if (state.status === "running" && state.inFlight) {
            const started = new Date(state.inFlight.startedAt).getTime();
            const fresh = Date.now() - started <= ACTIVE_TASK_GRACE_MS;
            console.log(fresh
              ? `العقدة ${state.inFlight.nodeId} قيد التنفيذ الآن (بدأت ${state.inFlight.startedAt}).`
              : `العقدة ${state.inFlight.nodeId} كانت قيد التنفيذ ولم تُسجل اكتمالاً (منذ ${state.inFlight.startedAt}) — متقطعة، تحتاج قراراً (لا استئناف تلقائي).`);
          }
          if (state.warnings && state.warnings.length > 0) {
            console.log(`تحذيرات التخزين (${state.warnings.length}): ${state.warnings.map((w) => redactSecrets(w)).join("؛ ")}`);
          }
        }
      }
      if (!jsonMode) await renderReliabilitySummary(system, targetTaskId);
      return;
    }

    const workspaceDir = join(process.cwd(), DEFAULT_WORKSPACE_ROOT);
    const tasks = await readdir(workspaceDir).catch(() => []);
    if (jsonMode) {
      const report = await statusReport(workspaceDir, system.providers);
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    if (tasks.length === 0) {
      console.log("لا توجد مهام سابقة في مجلد workspace.");
      return;
    }

    const stats = await workspaceStats(workspaceDir);
    const { interrupted, active } = await interruptedTaskScan(workspaceDir);
    console.log(`المهام الموجودة في workspace (${tasks.length}):`);
    const displayCap = STATUS_JSON_MAX_TASKS;
    for (const taskId of tasks.slice(0, displayCap)) {
      const exists = await system.stateStore.exists(taskId);
      if (exists) {
        const state = await system.stateStore.loadState(taskId).catch(() => undefined);
        if (state) console.log(`- ${taskId}: ${state.status} (آخر تحديث: ${state.updatedAt})`);
        else console.log(`- ${taskId}: غير قابل للقراءة`);
      }
    }
    if (tasks.length > displayCap) {
      console.log(`… و${tasks.length - displayCap} مهمة أخرى (تُعرض الأولى فقط).`);
    }
    if (interrupted.length > 0) {
      console.log(`⚠ مهام متقطعة تحتاج قراراً (${interrupted.length}): ${interrupted.map((item) => item.name).join("، ")} — لا استئناف تلقائي.`);
    }
    if (active.length > 0) {
      console.log(`مهام قيد التنفيذ الآن (${active.length}): ${active.map((item) => item.name).join("، ")}`);
    }
    console.log(`الحجم الإجمالي: ${formatBytes(stats.bytes)}. للتنظيف: الأمر clean.`);
    // Phase 8 — one honest health line: unknown is never rendered healthy.
    const report = await statusReport(workspaceDir, system.providers);
    if (report.health === "healthy") {
      console.log(`الصحة العامة: سليمة.`);
    } else if (report.health === "degraded") {
      const reasons: string[] = [];
      if (report.workspace.interrupted > 0) reasons.push(`${report.workspace.interrupted} مهمة متقطعة`);
      if (report.workspace.corrupted > 0) reasons.push(`${report.workspace.corrupted} مهمة تالفة`);
      if (report.workspace.orphanedRecords > 0) reasons.push(`${report.workspace.orphanedRecords} سجل يتيم`);
      if (report.workspace.staleTempFiles > 0) reasons.push(`${report.workspace.staleTempFiles} ملف مؤقت قديم`);
      console.log(`الصحة العامة: متدهورة (${reasons.join("، ") || "مشكلة غير مصنفة"}).`);
    } else {
      console.log(`الصحة العامة: غير معروفة (تعذر فحص مساحة العمل).`);
    }
    return;
  }

  if (command === "clean") {
    const dryRun = args.includes("--dry-run");
    const all = args.includes("--all");
    const olderThanArg = args.find((arg) => arg.startsWith("--older-than="));
    const workspaceDir = join(process.cwd(), DEFAULT_WORKSPACE_ROOT);
    const stats = await workspaceStats(workspaceDir);
    console.log(`مجلد workspace: ${stats.taskDirs} مهمة، ${formatBytes(stats.bytes)}.`);
    const olderThanMs = olderThanArg
      ? Math.max(0, Number(olderThanArg.split("=")[1]) * 24 * 60 * 60 * 1000)
      : undefined;
    const result = await cleanStaleTasks(workspaceDir, { all, olderThanMs, dryRun });
    const days = olderThanMs !== undefined ? olderThanMs / (24 * 60 * 60 * 1000) : 1;
    if (result.removed.length === 0 && result.removedStaleTmp.length === 0) {
      console.log(dryRun ? `لا توجد مهام أقدم من ${days} يوم لتنظيفها.` : "لا شيء للحذف.");
    } else {
      console.log(`${dryRun ? "سيتم حذف (محاكاة)" : "تم حذف"} ${result.removed.length} مهمة (تبقى ${result.retained}):`);
      for (const name of result.removed.slice(0, 20)) console.log(`- ${name}`);
      if (result.removed.length > 20) console.log(`… و${result.removed.length - 20} أخرى.`);
    }
    if (result.removedStaleTmp.length > 0) {
      console.log(`${dryRun ? "سيتم حذف" : "حُذفت"} ${result.removedStaleTmp.length} ملفات مؤقتة قديمة: ${result.removedStaleTmp.slice(0, 5).join("، ")}${result.removedStaleTmp.length > 5 ? "…" : ""}`);
    }
    if (result.removedOrphanSideFiles.length > 0) {
      console.log(`${dryRun ? "سيتم حذف" : "حُذفت"} ${result.removedOrphanSideFiles.length} سجلات يتيمة: ${result.removedOrphanSideFiles.slice(0, 5).join("، ")}${result.removedOrphanSideFiles.length > 5 ? "…" : ""}`);
    }
    if (result.activeRetained.length > 0) {
      console.log(`لم تُحذف ${result.activeRetained.length} مهمة قيد التنفيذ الآن: ${result.activeRetained.slice(0, 5).join("، ")}${result.activeRetained.length > 5 ? "…" : ""}.`);
    }
    if (dryRun) console.log("أعد الأمر بدون --dry-run لتنفيذ الحذف فعليا.");
    return;
  }

  console.log(`أمر غير معروف: ${command}\nالأوامر المتاحة: start، doctor، task، status، providers، models، quota، clean، verify.`);
  process.exitCode = 1;
}

/** Phase 8 — JSON reliability summary for a single task (machine-readable). */
async function reliabilitySummary(system: ReturnType<typeof createPhase2System>, taskId: string): Promise<{
  auditOk: boolean | null;
  auditCount: number;
  failures: number;
  memory: number;
}> {
  try {
    const auditOk = await system.auditTrail.verify(taskId);
    const auditCount = (await system.auditTrail.read(taskId)).length;
    const failures = (await system.failureLedger.read(taskId)).length;
    const memory = (await system.sessionMemory.read(taskId)).length;
    return { auditOk, auditCount, failures, memory };
  } catch {
    return { auditOk: null, auditCount: 0, failures: 0, memory: 0 };
  }
}

/** Phase 5 — per-task reliability records summary (audit integrity, failures, memory). */
async function renderReliabilitySummary(system: ReturnType<typeof createPhase2System>, taskId: string): Promise<void> {
  const summary = await reliabilitySummary(system, taskId);
  if (summary.auditOk === null) {
    console.log("الموثوقية: غير قابلة للقراءة.");
    return;
  }
  const failures = await system.failureLedger.read(taskId);
  console.log(
    `الموثوقية: تدقيق ${summary.auditCount} حدث (${summary.auditOk ? "سلسلة سليمة" : "سلسلة معطوبة/معدّلة"})` +
    `؛ فشل مسجل ${summary.failures} (${failures.slice(0, 5).map((f) => `${f.phase}:${f.code}`).join("، ") || "—"})` +
    `؛ ذاكرة ${summary.memory} إدخال.`
  );
}

main().catch((error) => {
  console.error(`خطأ: ${redactSecrets(error instanceof Error ? error.message : String(error))}`);
  process.exitCode = 1;
});
