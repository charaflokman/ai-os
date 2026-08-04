# PHASE 3 REPORT

## الحالة

Phase 3 (طبقة التنفيذ والجودة — Execution & Quality Layer) مكتملة بالكامل — **PASS**.

النطاق: السياق الحتمي المقيّد بالتوكنات، المخرجات المنظمة، حلقة الأدوات الآمنة، البث، إعادة المحاولة الاختيارية، توزيع العقد والحصص المؤجلة، المقيم الحتمي، الاسترداد المحدود، سجل التدقيق القابل للتحقق، ذاكرة الجلسة المحدودة، نظافة مساحة العمل، وتقوية اختبارات المزوّدين — دون إضعاف `ProviderAdapter` أو النواة المجردة من المزوّدات أو رموز خروج CLI أو سلوك الاحتياط أو مصالحة الحصص أو تطبيق الحسابات المعطّلة.

## منهجية التحقق

1. خط أساس قبل البدء: `npm test` 579/579، `npm run doctor` 17/17 (exit 0)، `npm run check:secrets` PASS.
2. كل بوابة: تنفيذ + اختبارات مخصصة + تشغيل كامل للمجموعة (regression) + doctor + check:secrets قبل الانتقال للبوابة التالية.
3. عدم وجود TypeScript toolchain في المشروع (لا `typescript` في dependencies ولا `tsconfig.json`) — التحقق عبر `node --test` مع type-stripping + اختبارات استيراد سلوكية `node -e import(...)`.
4. مجموعة كاملة 670/670 عبر 151 مجموعة اختبار، بدون شبكة وبدون مفاتيح إنتاج.

## البوابات (Gates)

### Gate 3.0 — الأمان والحسابات وCLI (13 اختباراً)
- اشتراك `AccountRegistry` وإشعار المزوّدين عبر `syncAccount`؛ تعطيل حساب يمنع التنفيذ بلا أي I/O شبكي (`POLICY_BLOCK`).
- تحرير كل رسائل أخطاء CLI؛ فحص doctor الصارم `--strict` يمسح `private/`.

### Gate 3.1 — السياق والمخرجات المنظمة والأدوات والبث والاسترجاع (18 اختباراً)
- `ContextAssembler`: أقسام عربية مرتبة بالأولوية (`## المهمة` … `## النتائج السابقة`) ضمن ميزانية `budgetForModel` = نافذة السياق − المخرجات المتوقعة − احتياط 512؛ إصلاح `fitPrefix` ليُقاس مع اسم القسم؛ إزالة تقييد `maxInputTokens` الذي كان يقصّ المحتوى الحقيقي.
- مخرجات منظمة بلغة كل مزوّد أصلية: openai `json_object`، anthropic تعليمة نظام عربية + `input_schema`، gemini `responseSchema`+`responseMimeType`، ollama `format:"json"` — مع بوابة تحقق حتمية عبر `validateJsonAgainstSchema` واحتياط عند المخالفة.
- أدوات آمنة فقط (`math.evaluate`, `text.token_count`) مع قائمة مسموحات وحد أعلى 4 تكرارات؛ سجل أدوات كامل لكل المزوّدات (tool_use/tool_result لـ anthropic، tool_calls لـ openai/openrouter/ollama، functionDeclarations لـ gemini).
- بث عبر `parseSseStream` (SSE) لـ anthropic/openai/openrouter، NDJSON لـ ollama، `generateContentStream` لـ gemini؛ مسار `streamRoute` ينحدر لنفس المسار عبر `execute` عند الفشل.
- استرجاع (retry) اختياري عبر `options.retryPolicy` فقط — بدونه لا إعادة محاولة (حماية اختبارات Phase 2.11 J: «محاولة واحدة بالضبط»).
- إصلاح انحدار في مسار الحصص: النتيجة الاصطناعية تحمل `metadata` (routeMetadata) لتبقى `reconcileQuota` قادرة على تطبيق `rateLimitHeaders` (اختبار 2.8a/12 يتوقع `tpmRemaining = 5555`).

### Gate 3.2 — التوزيع والتقييم وسجل الفشل والاسترداد (12 اختباراً)
- `dispatchLabel` (plan:structure … intake:brief) و`allocateDeferredBudget` حتمي تحت سقف صارم `maxTotalTokens ?? expectedInputTokens×8` مع تكرار اقتطاع مضمون.
- مقيم حتمي `deterministic_rules`: تسريب سر → FAIL فوراً (score 0)، حجم المخرجات (20–50,000 حرفاً)، تغطية معايير النجاح (≥80 PASS، ≥50 NEEDS_REVIEW) وتغطية التحقق (−30).
- `FailureLedger` لكل مهمة (`${taskId}.failures.json`) مع تحرير الرسائل؛ استرداد محدود بـ `MAX_RECOVERY_ATTEMPTS = 2` مع رفع الميزانية `recoveryBudget(original×(1+0.5×attempt))`؛ التقييم اختياري تماماً (متوافق مع السلوك السابق).
- تسجيل فشل واحد لكل مرحلة؛ استثناء رسائل `evaluation_failed` من التسجيل المزدوج في مسار catch.

### Gate 3.3 — سجل تدقيق منظم (8 اختبارات)
- `AuditTrail`: JSONL إضافي فقط لكل مهمة، سلسلة هاش SHA-256 (`prevHash`→`hash`)، `verify()` يكتشف أي تعديل أو إعادة ترتيب، كل الحمولات محرّرة قبل الكتابة.
- أحداث المنفذ: mission_started، node_started، node_evaluated، recovery_attempted، approval_blocked، dispatch_failed، node_completed، node_failed، task_completed/task_finished/task_interrupted.
- **خطأ أمني حقيقي اكتُشف وأُصلح في `redactSecrets`** (`src/core/tracing.ts`): النمط key-value كان يلتهم علامات الاقتباس المحيطة في JSON (`{"apiKey":"[REDACTED]"}` → `{"[REDACTED]}`) مما يكسر `JSON.parse` لأي حمولة منظمة. أُصلح بفصل أنماط القيم الخام عن نمط key-value محافظ على الاقتباسات، مع تغطية تراجع ضمن المجموعة الكاملة.

### Gate 3.4 — ذاكرة الجلسة (7 اختبارات)
- `SessionMemory`: سجلات لكل مهمة، حدود (16 إدخالاً / 8,000 حرفاً) مع إخلاء الأقدم حتمياً، كتابة محرّرة، digest مخزّن مع `verify()` يكشف العبث، قسم `## الذاكرة` حتمي يُحقن في استفسارات العقد اللاحقة.
- سجلات المنفذ عند الاكتمال والفشل والفشل في التوزيع ومحاولات الاسترداد.

### Gate R — نظافة مساحة العمل (10 اختبارات)
- ثابت واحد `DEFAULT_WORKSPACE_ROOT = "workspace"` في `src/core/workspace.ts` بدل 6 قيم حرفية مكررة (state/tracing/system/doctor/cli/securityScanner).
- `workspaceStats` و`listTaskDirs` (تصنيف `task_*` أو وجود `state.json`) و`cleanStaleTasks` (فقط مجلدات المهام؛ `--dry-run` لا يحذف شيئاً؛ لا يمس المجلدات غير المهام حتى مع `--all`).
- أمر CLI جديد `clean` (`--dry-run`/`--all`/`--older-than=N`) + ملخص الحجم في `status` + فحص «Workspace hygiene» في doctor (يبقى exit 0).
- تم تنظيف مساحة العمل الفعلية: **2,844 مجلد مهام تجريبية / 14.4 MB** عبر الأمر الجديد.

### Gate S — تقوية اختبارات المزوّدين (23 اختباراً)
- تغطية الثغرات المتبقية بلا مفاتيح حية: `stream()` شاملة لكل المزوّدات الخمسة (SSE لـ anthropic/openai/openrouter، NDJSON متقطع لـ ollama، stubs SDK لـ gemini)، تنسيق الأدوات والسجل على الشبكة (input_schema/tool_use لـ anthropic، function tools/tool_calls لـ openai/openrouter/ollama، functionDeclarations/responseSchema لـ gemini)، وسيمانتيك الحساب (نسخ دفاعية في `getAccount`، تعطيل/تفعيل بلا شبكة عبر `syncAccount`، تمرير الحصص).

### Gate 4.0 — استكمال مصالحة الحصص في مسار البث (معالجة ثغرة التدقيق 1) (اختبار واحد جديد)
- التدقيق النهائي المستقل وجد أن إصلاح الحصص السابق (النتيجة الاصطناعية تحمل `routeMetadata`) كان جزئياً: مسار الأدوات يعمل، لكن مسار البث كان يفقد `metadata` (`metadata: undefined` في خطوة `streamRoute` → `callOutcome`)، فتُطبَّق `consumeQuota` بالتوكنات بدل رؤوس `x-ratelimit-*`.
- الإصلاح إضافي 100%: `ProviderStreamResult` يكتسب حقلاً اختيارياً `metadata` (مطابقاً لـ `ProviderExecutionResult.metadata`)؛ رؤوس الحصص تُلتقط في `stream()` لأربعة مزوّدات عبر fetch (openai/openrouter: `rateLimitHeaders` + `retryAfterSeconds`، anthropic/ollama: `rateLimitHeaders`)؛ `streamRoute` يمرر `metadata` → النتيجة الاصطناعية → `reconcileQuota` دون أي تغيير في منطق المصالحة؛ `MockProvider.stream()` يمرر metadata القادمة من `execute()`.
- **استثناء موثق**: gemini يعبر `@google/genai` SDK الذي لا يكشف رؤوس الاستجابة — مساراه (execute و stream) محرومان من الرؤوس بشكل متسق، وتُطبَّق له مصالحة التوكنات؛ لا يُختلق أي quota.
- اختبار النقل `J6` (في `tests/phase2.9_providers.test.ts`): تنفيذ بـ `preferStreaming: true` عبر OpenAI حقيقي بـ fetch محقون يرد ببث SSE ورؤوس `x-ratelimit-remaining-tokens: 5555` / `x-ratelimit-remaining-requests: 30`؛ يتوقع `tpmRemaining = 5555` و`rpmRemaining = 30` و`source = "api"` في السجل. **أحمر على الكود القديم** (رُجع مؤقتاً سطر النشر وتأكد الفشل) **وأخضر بعد الإصلاح**.

## الإصلاحات الجوهرية (بخلاف منطق البوابات)

| # | الخطأ | الشدة | الملف | الإصلاح |
|---|---|---|---|---|
| 1 | `redactSecrets` يكسر JSON المنظم (التهام علامات الاقتباس) | أمني/حرج | `src/core/tracing.ts` | تمرير key-value محافظ على الاقتباسات + حارس `[REDACTED]` |
| 2 | `AuditTrail.append` كان يكتب الحمولة الخام (سرّ داخل `data`) مع الهاش فقط فوق النص المحرّر | أمني | `src/core/audit.ts` | تحرير `data` قبل البناء/الكتابة |
| 3 | انحدار الحصص في مسار الأدوات/البث (فقدان `metadata`) | انحدار 2.8a | `src/core/executor.ts` | نتيجة اصطناعية تحمل `routeMetadata`؛ ثم إكمال مسار البث في Gate 4.0 (`ProviderStreamResult.metadata` + التقاط الرؤوس في `stream()` لأربعة مزوّدات + تمرير عبر `streamRoute`) |

## النتائج النهائية

- `npm test`: **671/671** (151 مجموعة اختبار) — من بينها 91 اختباراً جديداً في Phase 3 (13 + 18 + 12 + 8 + 7 + 10 + 23) واختبار Gate 4.0 (J6).
- `npm run doctor -- --strict`: exit 0.
- `npm run check:secrets`: PASS.
- اختبارات التكامل الحية (`tests/integration/*`) غير مشمولة في `tests/*.test.ts` (glob) وتبقى سليمة للتشغيل الشرطي بالمفاتيح.
- `workspace/`: نظيفة بعد التنظيف (لا مهام تجريبية).

## التزمات Phase 4

لا توجد — لا SQLite، لا Web/Desktop UI، لا مزوّدون جدد، لا بنية جديدة. Phase 3 توقفت عند حدها المتفق عليه.
