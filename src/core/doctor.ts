import { access, mkdir, readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { SecurityScanner } from "./securityScanner.ts";
import { CredentialResolver } from "./credentialResolver.ts";
import { createPhase2System } from "./system.ts";
import { AuditTrail } from "./audit.ts";
import { DEFAULT_WORKSPACE_ROOT, workspaceStats, formatBytes, DEFAULT_STALE_AFTER_MS, interruptedTaskScan, corruptedTaskScan, listOrphanedSideFiles, listStaleTmpFiles } from "./workspace.ts";
import { readManifest, CURRENT_FORMAT_VERSION, upgradeWorkspace, manifestPath } from "./manifest.ts";
import { SessionMemory } from "./sessionMemory.ts";

export interface DoctorCheck {
  name: string;
  ok: boolean;
  message: string;
}

export interface DoctorOptions {
  /** Strict security mode: also scans private/ for secrets. Used by check:secrets. */
  strict?: boolean;
}

const REAL_PROVIDERS = [
  { id: "anthropic", label: "Anthropic Provider" },
  { id: "openai", label: "OpenAI Provider" },
  { id: "openrouter", label: "OpenRouter Provider" },
  { id: "mistral", label: "Mistral Provider" },
  { id: "deepseek", label: "DeepSeek Provider" },
  { id: "groq", label: "Groq Provider" },
  { id: "local", label: "Local Ollama Provider" },
] as const;

export async function runDoctor(root = process.cwd(), options: DoctorOptions = {}): Promise<DoctorCheck[]> {
  const workspaceRoot = join(root, DEFAULT_WORKSPACE_ROOT);
  await mkdir(workspaceRoot, { recursive: true });
  const checks: DoctorCheck[] = [];
  checks.push({ name: "Node.js", ok: Number(process.versions.node.split(".")[0]) >= 24, message: `Node.js ${process.versions.node}` });
  checks.push(await fileCheck(root, "package.json", "ملف package.json"));
  checks.push(await fileCheck(root, "src/cli/index.ts", "ملف CLI"));
  checks.push(await fileCheck(root, ".env.example", "ملف .env.example"));
  checks.push(await gitignoreCheck(root, ".env", ".env مستبعد من Git"));
  checks.push(await gitignoreCheck(root, "private/", "private/ مستبعد من Git"));
  checks.push(await fileCheck(root, "private/accounts.local.json", "السجل المحلي الخاص"));
  checks.push(await secretsCheck(root));
  checks.push(await securityScannerCheck(root, options.strict === true));
  checks.push(await accountRegistryCheck(root));
  checks.push({ name: "Mock providers", ok: true, message: "Phase 1 يستخدم مزودين وهميين فقط ولا يحتاج مفاتيح إنتاج." });
  checks.push(geminiKeyCheck());
  checks.push(credentialResolverCheck());
  checks.push(await workspaceHygieneCheck(workspaceRoot));
  checks.push(await taskStateCheck(workspaceRoot));
  checks.push(await corruptedRecordsCheck(workspaceRoot));
  checks.push(await orphanedRecordsCheck(workspaceRoot));
  checks.push(await staleTmpCheck(workspaceRoot));
  checks.push(await manifestCheck(workspaceRoot));
  checks.push(reliabilityWiringCheck());
  checks.push(await reliabilityRecordsCheck(workspaceRoot));
  checks.push(...await providerStatusChecks());
  return checks;
}

export function renderDoctor(checks: DoctorCheck[]): string {
  const lines = ["AI OS Doctor", ""];
  for (const check of checks) {
    lines.push(`${check.ok ? "[OK]" : "[FAIL]"} ${check.name}: ${check.message}`);
  }
  lines.push("");
  lines.push(checks.every((check) => check.ok) ? "النظام جاهز للعمل محليا." : "يوجد شيء يحتاج إصلاح قبل المتابعة.");
  return lines.join("\n");
}

async function workspaceHygieneCheck(workspaceRoot: string): Promise<DoctorCheck> {
  const stats = await workspaceStats(workspaceRoot);
  const days = DEFAULT_STALE_AFTER_MS / (24 * 60 * 60 * 1000);
  const oldest = stats.oldestTaskMs !== null ? new Date(stats.oldestTaskMs).toISOString().slice(0, 10) : "—";
  return {
    name: "Workspace hygiene",
    ok: true,
    message: `${stats.taskDirs} مهمة، ${formatBytes(stats.bytes)}. الأقدم: ${oldest}. للتنظيف: الأمر clean (بدون --dry-run بعد المراجعة، يحذف المهام الأقدم من ${days} يوم).`,
  };
}

/** Phase 6 — interrupted (crashed) task detection + durable-state manifest status. */
async function taskStateCheck(workspaceRoot: string): Promise<DoctorCheck> {
  const { interrupted, active } = await interruptedTaskScan(workspaceRoot);
  const corrupted = await corruptedTaskScan(workspaceRoot);
  const total = interrupted.length + active.length + corrupted.length;
  if (total === 0) {
    return { name: "Task state", ok: true, message: "لا مهام قيد التنفيذ أو متقطعة أو تالفة." };
  }
  const detail = interrupted.length > 0
    ? `${interrupted.length} مهمة متقطعة (محتاجة قرار): ${interrupted.slice(0, 5).map((item) => item.name).join("، ")}`
    : "";
  const activeDetail = active.length > 0 ? `${active.length} مهمة قيد التنفيذ الآن` : "";
  // Phase 8 — D1: a corrupted (unparseable) state.json is never invisible,
  // even when the manifest says the workspace is current.
  const corruptDetail = corrupted.length > 0
    ? `${corrupted.length} مهمة بملف حالة تالف (لا يمكن استئنافها): ${corrupted.slice(0, 5).map((item) => item.name).join("، ")}`
    : "";
  return {
    name: "Task state",
    ok: interrupted.length === 0 && corrupted.length === 0,
    message: [detail, activeDetail, corruptDetail].filter(Boolean).join("؛ ") || "حالة مهام غير متوقعة.",
  };
}

/**
 * Phase 8 — D1: corrupted per-task side-store records (memory digests and
 * failure ledgers that do not parse) are reported explicitly. Unlike audit
 * chains they carry no chain check, but a syntactically corrupt file means
 * the record was torn or tampered with and needs an operator decision.
 */
async function corruptedRecordsCheck(workspaceRoot: string): Promise<DoctorCheck> {
  const entries = await readdir(workspaceRoot, { withFileTypes: true }).catch(() => []);
  const memory = new SessionMemory(workspaceRoot);
  const broken: string[] = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const taskId = entry.name.replace(/\.memory\.json$/u, "");
    if (entry.name.endsWith(".memory.json") && taskId.length > 0) {
      if (await memory.isCorrupt(taskId)) broken.push(`${entry.name}: ذاكرة تالفة`);
      continue;
    }
    const ledgerId = entry.name.replace(/\.failures\.json$/u, "");
    if (entry.name.endsWith(".failures.json") && ledgerId.length > 0) {
      const content = await readFile(join(workspaceRoot, entry.name), "utf8").catch(() => "");
      let parseable = false;
      if (content.length > 0) {
        try {
          parseable = Array.isArray(JSON.parse(content));
        } catch {
          parseable = false;
        }
      }
      if (!parseable) broken.push(`${entry.name}: سجل فشل تالف`);
    }
  }
  if (broken.length === 0) {
    return { name: "Record integrity", ok: true, message: "سجلات الذاكرة والفشل سليمة." };
  }
  return {
    name: "Record integrity",
    ok: false,
    message: `${broken.length} سجل معطوب: ${broken.slice(0, 5).join("؛ ")}.`,
  };
}

/**
 * Phase 8 — D2: side-store records (`<taskId>.audit.jsonl`, `.memory.json`,
 * `.failures.json`) whose owning task dir is gone. They are deletable garbage
 * and `clean` removes them; doctor reports them so they are never invisible.
 */
async function orphanedRecordsCheck(workspaceRoot: string): Promise<DoctorCheck> {
  const orphans = await listOrphanedSideFiles(workspaceRoot);
  if (orphans.length === 0) {
    return { name: "Orphaned records", ok: true, message: "لا سجلات يتيمة." };
  }
  return {
    name: "Orphaned records",
    ok: false,
    message: `${orphans.length} سجل يتيم (مهمته غير موجودة): ${orphans.slice(0, 5).join("، ")}. ينظفها الأمر: clean.`,
  };
}

/**
 * Phase 8 — D4: stale atomic-store `.tmp` files at the workspace root are
 * orphaned crash remnants; doctor reports them (clean removes them).
 */
async function staleTmpCheck(workspaceRoot: string): Promise<DoctorCheck> {
  const stale = await listStaleTmpFiles(workspaceRoot);
  if (stale.length === 0) {
    return { name: "Stale temp files", ok: true, message: "لا ملفات مؤقتة قديمة." };
  }
  return {
    name: "Stale temp files",
    ok: false,
    message: `${stale.length} ملف مؤقت قديم (أثر كتابة متعطلة): ${stale.slice(0, 5).join("، ")}. ينظفها الأمر: clean.`,
  };
}

async function manifestCheck(workspaceRoot: string): Promise<DoctorCheck> {
  const manifest = await readManifest(workspaceRoot);
  if (manifest && manifest.formatVersion >= CURRENT_FORMAT_VERSION) {
    return { name: "State manifest", ok: true, message: `الإصدار ${manifest.formatVersion} — ${manifest.taskCount} مهمة موثقة.` };
  }
  const result = await upgradeWorkspace(workspaceRoot);
  if (result.verified) {
    return { name: "State manifest", ok: true, message: `تم الترقية إلى الإصدار ${result.formatVersion} — ${result.taskCount} مهمة موثقة.` };
  }
  return {
    name: "State manifest",
    ok: false,
    message: result.errors.length > 0
      ? `تعذر الترقية: ${result.errors.slice(0, 3).join("؛ ")}.`
      : `الملف ${manifestPath(workspaceRoot)} غير متاح.`,
  };
}

/** Phase 5 — production reliability composition is wired in every system. */
function reliabilityWiringCheck(): DoctorCheck {
  const system = createPhase2System();
  const summary = system.executor.reliabilitySummary;
  const all = summary.audit && summary.sessionMemory && summary.failureLedger;
  const detail = summary.audit ? "سجل التدقيق" : "—";
  const memory = summary.sessionMemory ? "ذاكرة الجلسة" : "—";
  const ledger = summary.failureLedger ? "سجل الفشل" : "—";
  return {
    name: "Reliability layer",
    ok: all,
    message: all
      ? `الطبقة الإنتاجية للموثوقية موصولة: ${detail}، ${memory}، ${ledger}.`
      : `التركيب الإنتاجي ناقص: تدقيق=${detail}، ذاكرة=${memory}، فشل=${ledger}.`,
  };
}

const MAX_AUDIT_VERIFY = 200;

/** Phase 5 — verifies persisted audit chains and reports reliability record growth. */
async function reliabilityRecordsCheck(workspaceRoot: string): Promise<DoctorCheck> {
  try {
    const entries = await readdir(workspaceRoot, { withFileTypes: true }).catch(() => []);
    const auditFiles = entries.filter((item) => item.isFile() && item.name.endsWith(".audit.jsonl")).map((item) => item.name);
    const memoryNames = entries.filter((item) => item.isFile() && item.name.endsWith(".memory.json")).map((item) => item.name);
    const failureCount = entries.filter((item) => item.isFile() && item.name.endsWith(".failures.json")).length;

    const dated = await Promise.all(
      auditFiles.map(async (name) => {
        const info = await stat(join(workspaceRoot, name)).catch(() => null);
        return { name, mtimeMs: info?.mtimeMs ?? 0, size: info?.size ?? 0 };
      })
    );
    // Newest first, so the verification cap covers the most recent records.
    const newestFirst = dated.sort((a, b) => b.mtimeMs - a.mtimeMs).map((d) => d.name);
    const bytes = dated.reduce((sum, d) => sum + d.size, 0);

    const trail = new AuditTrail(workspaceRoot);
    const capped = newestFirst.length > MAX_AUDIT_VERIFY;
    const checked = newestFirst.slice(0, MAX_AUDIT_VERIFY);
    let tampered = 0;
    for (const name of checked) {
      const taskId = name.replace(/\.audit\.jsonl$/u, "");
      if (!(await trail.verify(taskId))) tampered += 1;
    }
    const intact = checked.length - tampered;
    const capNote = capped ? ` (فحص ${MAX_AUDIT_VERIFY} منها)` : "";

    // Phase 8 — D3: memory digests are verified; failure ledgers are checked
    // for parseability (they carry no digest by design — documented).
    const memory = new SessionMemory(workspaceRoot);
    let memoryIntact = 0;
    let memoryBroken = 0;
    for (const name of memoryNames.slice(0, MAX_AUDIT_VERIFY)) {
      const taskId = name.replace(/\.memory\.json$/u, "");
      if (await memory.verify(taskId)) memoryIntact += 1;
      else memoryBroken += 1;
    }

    const detail = `${newestFirst.length} سجل تدقيق${capNote}: ${intact} سليمة، ${tampered} معطوبة. ذاكرة: ${memoryNames.length} (${memoryIntact} سليمة، ${memoryBroken} معطوبة). فشل: ${failureCount}. الحجم: ${formatBytes(bytes)}.`;
    const ok = tampered === 0 && memoryBroken === 0;
    return {
      name: "Audit integrity",
      ok,
      message: ok
        ? detail
        : tampered > 0
          ? `${tampered} سجل تدقيق معطوب أو معدّل (تعرض للعبث) — راجع السجلات قبل المتابعة. ${detail}`
          : `${memoryBroken} ملف ذاكرة معطوب أو معدّل. ${detail}`,
    };
  } catch {
    return { name: "Audit integrity", ok: false, message: "تعذر فحص سجلات التدقيق." };
  }
}

async function fileCheck(root: string, relativePath: string, label: string): Promise<DoctorCheck> {
  try {
    await access(join(root, relativePath));
    return { name: label, ok: true, message: "موجود." };
  } catch {
    return { name: label, ok: false, message: "غير موجود." };
  }
}

async function gitignoreCheck(root: string, pattern: string, label: string): Promise<DoctorCheck> {
  const content = await readFile(join(root, ".gitignore"), "utf8").catch(() => "");
  return { name: label, ok: content.split(/\r?\n/u).includes(pattern), message: content.includes(pattern) ? "صحيح." : `النمط ${pattern} غير موجود في .gitignore.` };
}

async function secretsCheck(root: string): Promise<DoctorCheck> {
  const findings: string[] = [];
  const secretRegex = /sk-[a-zA-Z0-9_-]{20,}|-----BEGIN (?:RSA |OPENSSH |EC |)PRIVATE KEY-----|API_KEY=["']?[A-Za-z0-9_-]{16,}["']?/u;

  for (const path of await listFiles(root)) {
    if (/[/\\](?:private|workspace|\.research|node_modules|\.git|dist|tests?)[/\\]/u.test(path)) continue;
    if (path.endsWith("doctor.ts") || path.endsWith("tracing.ts")) continue;
    const content = await readFile(path, "utf8").catch(() => "");
    if (/[\w.+-]+@gmail\.com/iu.test(content)) findings.push(`${path}: يحتوي معرف بريد شخصي.`);
    
    // Ignore documentation examples or placeholder patterns
    const sanitized = content
      .replace(/<[^>]+>/g, "")
      .replace(/YOUR_[A-Z_]+/g, "")
      .replace(/\[REDACTED\]/g, "");

    if (secretRegex.test(sanitized)) findings.push(`${path}: احتمال وجود secret.`);
  }
  return {
    name: "No obvious secrets",
    ok: findings.length === 0,
    message: findings.length === 0 ? "لم يتم العثور على أسرار أو معرفات شخصية في الملفات العامة." : findings.join("; ")
  };
}

function geminiKeyCheck(): DoctorCheck {
  const key = process.env.GEMINI_API_KEY?.trim() || "";
  return {
    name: "Gemini API Key",
    ok: true,
    message: key.length > 0
      ? "GEMINI_API_KEY موجود (القيمة غير مطبوعة)."
      : "GEMINI_API_KEY غير موجود. مزود Gemini سيكون UNAVAILABLE.",
  };
}

async function listFiles(root: string): Promise<string[]> {
  const results: string[] = [];
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(dir)) {
      const full = join(dir, entry);
          if (/[/\\](?:private|workspace|\.research|node_modules|\.git|dist|tests?)$/u.test(full)) continue;
      const info = await stat(full);
      if (info.isDirectory()) await walk(full);
      else results.push(full);
    }
  }
  await walk(root);
  return results;
}

async function securityScannerCheck(root: string, strict: boolean): Promise<DoctorCheck> {
  const scanner = new SecurityScanner();
  const findings: string[] = [];
  for (const filePath of await listFiles(root)) {
    for (const finding of await scanner.scanFile(filePath)) {
      findings.push(`${finding.filePath}:${finding.lineNumber} (${finding.pattern})`);
    }
  }
  if (strict) {
    // Strict mode extends the scan to private/ (gitignored but still a real
    // leak vector if a credential is ever written into accounts.local.json).
    for (const filePath of await listFilesUnder(root, "private")) {
      for (const finding of await scanner.scanFile(filePath)) {
        findings.push(`${finding.filePath}:${finding.lineNumber} (${finding.pattern})`);
      }
    }
  }
  if (findings.length === 0) {
    return { name: "Security Scanner", ok: true, message: "ماسح الأمان لم يجد أي أسرار في الملفات العامة." };
  }
  const details = findings.slice(0, 3).join("; ");
  const more = findings.length > 3 ? ` و ${findings.length - 3} أخرى` : "";
  return { name: "Security Scanner", ok: false, message: `تم العثور على ${findings.length} نتيجة محتملة: ${details}${more}` };
}

async function listFilesUnder(root: string, relativeDir: string): Promise<string[]> {
  const results: string[] = [];
  const base = join(root, relativeDir);
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(dir).catch(() => [])) {
      const full = join(dir, entry);
      const info = await stat(full).catch(() => null);
      if (!info) continue;
      if (info.isDirectory()) await walk(full);
      else results.push(full);
    }
  }
  await walk(base);
  return results;
}

async function accountRegistryCheck(root: string): Promise<DoctorCheck> {
  try {
    const content = await readFile(join(root, "private", "accounts.local.json"), "utf8");
    const data = JSON.parse(content);
    if (!data.accounts || !Array.isArray(data.accounts)) {
      return { name: "Local account registry", ok: false, message: "الملف المحلي لا يحتوي على accounts مصفوفة." };
    }
    const enabled = data.accounts.filter((a: { enabled?: boolean }) => a.enabled);
    if (enabled.length > 0) {
      return { name: "Local account registry", ok: false, message: `${enabled.length} حساب/حسابات مفعّلة في السجل المحلي. يجب تعطيل الحسابات غير المستخدمة.` };
    }
    return { name: "Local account registry", ok: true, message: `${data.accounts.length} حساب مسجل (الكل معطل).` };
  } catch {
    return { name: "Local account registry", ok: false, message: "غير موجود أو غير قابل للقراءة." };
  }
}

function credentialResolverCheck(): DoctorCheck {
  const resolver = new CredentialResolver();
  const available = resolver.listAvailableProviders();
  if (available.length === 0) {
    return { name: "Credential Resolver", ok: true, message: "لا توجد مفاتيح API في البيئة (آمن في Phase 1)." };
  }
  return { name: "Credential Resolver", ok: true, message: `${available.length} مزود بمفاتيح API متاحة (غير مطبوعة).` };
}

/**
 * Phase 2.10: per-provider connectivity, credential safety and policy status
 * checks. Keyed providers are checked offline (no network); the local Ollama
 * daemon is probed on localhost with a short timeout. Values are never printed.
 */
async function providerStatusChecks(): Promise<DoctorCheck[]> {
  const system = createPhase2System();
  const checks: DoctorCheck[] = [];
  for (const { id, label } of REAL_PROVIDERS) {
    const provider = system.providerRegistry.get(id);
    if (!provider) {
      checks.push({ name: label, ok: false, message: "المزوّد غير مسجل في النظام." });
      continue;
    }
    const account = provider.getAccount();
    const policy = system.policyEngine.getPolicy(id);

    const auth = account.authenticationMethod === "local"
      ? "محلي (بدون مفتاح)"
      : account.authenticationMethod === "api_key" ? "مفتاح API" : account.authenticationMethod;

    const credential = account.authenticationMethod === "local"
      ? "لا يتطلب مفتاحاً"
      : system.accountRegistry.hasCredential(account.accountResourceId)
        ? "المفتاح متاح (غير مطبوع)"
        : "لا يوجد مفتاح — المزوّد UNAVAILABLE";

    const policyStatus = !policy
      ? "غير مسجلة"
      : policy.policyStatus === "ALLOWED" ? "مسموح"
      : policy.policyStatus === "PROHIBITED" ? "محظور"
      : "غير واضحة — تتطلب موافقة بشرية قبل الاستخدام";

    const connectivity = id === "local"
      ? await isOllamaReachable() ? "المحرك المحلي متصل" : "المحرك المحلي غير متصل (لا يلزم إلا للاستخدام المحلي)"
      : (await provider.healthCheck(false)).status === "UNAVAILABLE" ? "UNAVAILABLE" : "جاهز";

    checks.push({
      name: label,
      ok: true,
      message: `الاتصال: ${connectivity}. المصادقة: ${auth}. السياسة: ${policyStatus}. ${credential}.`,
    });
  }
  return checks;
}

async function isOllamaReachable(): Promise<boolean> {
  try {
    const response = await fetch("http://localhost:11434/v1/models", { signal: AbortSignal.timeout(1500) });
    return response.ok;
  } catch {
    return false;
  }
}
