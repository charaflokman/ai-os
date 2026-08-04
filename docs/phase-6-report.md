# PHASE 6 REPORT

## 1. الملخص

Phase 6 (التحصين الدائم للحالة — Durable State & Persistence) اكتمل تنفيذه واعتماده بنجاح — **COMPLETE WITH ACCEPTED LIMITATIONS**.

النتيجة: أصبحت كل ملفات الحالة المهمة تُكتب ذرّيًا (tmp + fsync + rename)، وسجل التدقيق يميّز ذيل الانهيار (crash tail) عن التلف الحقيقي ويفشل مغلقًا (fail-closed) عند التمديد فوق سلسلة معدّلة، وذاكرة الجلسة وسجل الفشل لا تتحوّل من حالة تالفة إلى حالة تبدو صحيحة، ووُضِع marker write-ahead (`inFlight`) قبل أي استدعاء مزود ليُعرّف المهام المتقطعة، و`clean` لا يحذف مهمة قيد التنفيذ، وأُضيفت بنية إصدارات (manifest) مع ترقية آلية، وتحوّل `doctor` إلى سطح تعرّف على الحالة المتقطعة. كل ذلك بدون SQLite وبدون اعتماديات جديدة وبدون تغيير في الواجهات العامة.

## 2. الأدلة على المعمارية

1. إعادة تحقق من خط الأساس بعد Phase 5 (2026-07-31): `npm test` **709/709** (161 Suite، بدون فشل/تخطي)؛ `npm run doctor` خروج 0؛ `check:secrets` خروج 0؛ package.json لم يتغير (الاعتماد الوحيد `@google/genai`، Node ≥24، اختبارات عبر `node --test tests/*.test.ts`)؛ workspace نظيف (0 مهام/0 سجلات بعد تنظيف Phase 5).
2. رسم خريطة المعمارية الحالية: durable — mission/plan/state (مجلدات لكل مهمة، tmp+rename بدون fsync)، traces (إلحاق JSONL في مجلد المهمة)، audit (`<taskId>.audit.jsonl` إلحاق على الجذر مع سلسلة SHA-256)، memory (`<taskId>.memory.json` كتابة مباشرة — غير ذرّية)، failures (`<taskId>.failures.json` كتابة مباشرة — غير ذرّية). Ephemeral — quota (في الذاكرة فقط، `consumeQuota` يحافظ على source/confidence)، تفعيل/تعطيل الحسابات (في الذاكرة، بلا واجهة CLI؛ بيانات الاعتماد فقط عبر `CredentialResolver`).
3. **فشل القراءة الكاذب**: `audit.read()` كان يعيد `[]` عند أي سطر خاطئ ثم `verify()` يمر (يقرأ عبر نفس المسار) — سلسلة معدّلة وسطًا تصبح غير مرئية و"موثّقة".

## 3. تحليل الجذور (P1–P6)

- **P1 — تمزق الكتابة يفسد memory/failures ثم يُقدَّم صامتًا كفارغ** (كتابة مباشرة `writeFile` في `sessionMemory.ts` و`failureRecord.ts`). انتهك مبدأ "لا تحوّل حالة تالفة إلى حالة تبدو صحيحة".
- **P2 — نجاح زائف للتدقيق عند التلف**: سطر تالف في المنتصف يجعل السجل كله غير مرئي وموثّقًا.
- **P3 — لا نية write-ahead**: اكتمال العقدة يُكتب بعد استدعاء المزود؛ انهيار بينهما يعيد تنفيذ العقدة بعد الإقلاع (عمل خارجي مكرر).
- **P4 — المهام المتقطعة غير قابلة للتعرّف**: تبقى `status:"running"` للأبد ولا يبلغ عنها doctor ولا status.
- **P5 — `clean` قد يحذف مجلد مهمة بينما تُنفَّذ في عملية أخرى** (لا حارس في `cleanStaleTasks`).
- **P6 — لا بنية إصدارات/ترحيل ولا تنظيف للملفات المؤقتة اليتيمة** (`*.tmp` تُحسب ضمن بايتات الـ workspace).

## 4. خطة العمل (docs/phase-6-plan.md)

- كتبت `docs/phase-6-plan.md` قبل التنفيذ (محدّثة حتى آخر جلسة): المهمة، قائمة الفشل P1–P6، نموذج الملكية، الأهداف G1–G9، معايير القبول AC1–AC9، غير-الأهداف، والنطاق الممنوع.
- قرار العمارة: **البقاء على ملفات — رفض SQLite** (لا ثوابت معاملات عبر السجلات؛ الفجوة الحقيقية هي الذرّية على مستوى الملف الواحد؛ `node:sqlite` تجريبي يضيف سطح فشل وترحيل بلا منفعة للمعطيات الفعلية؛ مستخدم واحد CLI محلي). لا تشفير (بعد redaction لا تبقى أسرار؛ لا مصدر مفاتيح بدون خزنة). الـ quota/الحسابات تبقى غير مُستديمة عمدًا (لا يُختلق حداثة؛ UNKNOWN يجب أن يبقى UNKNOWN).
- مخاطرة P3 موثّقة: انهيار بعد استدعاء المزود قبل كتابة الاكتمال → إعادة تشغيل تعيد تنفيذ العقدة؛ التخفيف = marker `inFlight` + لا استئناف تلقائي (تعرّف فقط، إعادة تشغيل يدوية، موثّق).

## 5. التنفيذ

1. **`src/core/atomicStore.ts` (جديد)**: `writeJsonAtomic` (كتابة tmp → `handle.sync()` → rename؛ حذف tmp عند فشل rename) + إعادة محاولة rename محدودة على EPERM/EACCES/EBUSY (نافذة قفل Windows/مكافح الفيروسات)؛ `readJsonStrict` بتمييز `missing|syntax|io`؛ أُزيلت `orphanTmpName/isAtomicTmpName/removeStaleTmp` (التنظيف يعتمد على لاحقة `.tmp` فقط).
2. **`src/core/state.ts`**: إعادة كتابة على `writeJsonAtomic`/`readJsonStrict`؛ `readJsonOrThrow` يغلق بـ `ENOENT` + `missing_json_file:<path>` أو `corrupted_json_file:<path>`؛ `initialState` يضم `inFlight: null` و`warnings: []`.
3. **`src/core/types.ts`**: `TaskState.inFlight: { nodeId; startedAt; attempt } | null` + `warnings: string[]`.
4. **`src/core/audit.ts`**: `readRaw` يميّز ذيل الانهيار (سطر أخير ناقص فقط)؛ أي سطر آخر مشوّه أو خارج الترتيب (فحص seq مطبّق على آخر سطر مقروء أيضًا — إصلاح اكتشفه التدقيق) يرفع `corrupted`؛ `read()` تعيد `[]` عند التلف فقط؛ `verify()` تكذب عند التلف؛ `appendUnlocked` ترفض التمديد فوق سلسلة تالفة (`audit_trail_corrupted:<taskId>` — fail closed)؛ mutex لكل مهمة يسلّسِل الإلحاقات.
5. **`src/core/sessionMemory.ts` / `failureRecord.ts`**: حفظ ذرّي؛ `isCorrupt()`؛ `record()` مسلسل لكل مهمة ويرفض عند التلف (`session_memory_corrupted` / `failure_ledger_corrupted`)؛ دلالات `read/digest/verify` كما هي.
6. **`src/core/executor.ts`**: `runOnce` يعيد ترتيب — `warnings`/`inFlight` تُطبَّع عند التحميل؛ marker `inFlight` يُحفظ قبل أي استدعاء مزود؛ يُصفَّر في كل مسارات النهاية (blocked/no-route/failure/catch/interrupt/empty-plan/completed)؛ **الآثار التخزينية (trace/memory/audit) قبل `saveState`** (الحالة = نقطة الالتزام) ملفوفة بـ `effect(label, …)` الذي يلتقط فشل التخزين ويضيف `state.warnings` ويسجّل `storage_effect_failed` (فشل التدقيق الداخلي مبتلَع حتى لا يحجب الالتزام)؛ أثناء التدقيق صُحّح أيضًا: `mission_started` و`node_started` و`task_finished` (empty-plan) صارت كلها داخل `effect` (كانت استدعاءات مباشرة قد تُسقط المهمة عند كسر مخزن التدقيق).
7. **`src/core/workspace.ts`**: `ACTIVE_TASK_GRACE_MS = 10min` و`ORPHAN_TMP_MAX_AGE_MS = 1h`؛ `isTaskDirName` مُصدَّر؛ `taskActivity` (نشط = running + inFlight طازج)؛ `interruptedTaskScan` → `{ interrupted, active }`؛ `cleanStaleTasks` يحتفظ دائمًا بالمهام النشطة (حتى `all: true`) ويعيد `{ removed, retained, activeRetained, removedStaleTmp, dryRun }` ويزيل `.tmp` الجذرية الأقدم من ساعة (التوقيع القديم متوافق).
8. **`src/core/manifest.ts` (جديد)**: `.ai-os/manifest.json` `{ formatVersion: 1, createdAt, upgradedAt, taskCount }`؛ `readManifest`؛ `upgradeWorkspace` يتحقق من كل state.json (قابل للقراءة + taskId مطابق) ويلتزم فقط عند نجاح كامل؛ لا يعيد كتابة/حذف الحالة المصدرية؛ idempotent؛ أخطاء لكل مجلد.
9. **`src/core/doctor.ts`**: `taskStateCheck` (FAIL عند مهام متقطعة مع تفصيل عربي؛ ملاحظة للعدد النشط) و`manifestCheck` (ترقية تلقائية عند الحاجة + "تم الترقية إلى الإصدار 1 — N مهمة موثقة").
10. **`src/cli/index.ts`**: `status <taskId>` يعرض سطر in-flight (طازج = "قيد التنفيذ الآن" / قديم = "متقطعة… لا استئناف تلقائي") ويرقّع `warnings` بـ redaction؛ `status` بلا وسيط يعرض المتقطعة (`⚠` + لا استئناف تلقائي) والنشطة؛ `clean` يعرض `removedStaleTmp` و`activeRetained`.
11. **إصلاحات اختبارات أُثبتت أثناء التحقق**: عزل اختبارات doctor الحساسة للتلوث (agents_and_cli، phase2.10 D3/D4/D5، phase2.8b CLI3) على جذور نظيفة؛ `edge_cases` أصبح ينظف `corrupted_task_test` بعد الاختبار؛ إصلاح EPERM-rename عبر إعادة المحاولة في `writeJsonAtomic`.

## 6. الملاحظة 1 — atomicStore

- الكتابة: `open(tmp,"w")` → writeFile → `sync()` → `close()` → `rename(tmp, target)`؛ الترتيب يضمن: لا يوجد أبدًا ملف ممزق في المسار المستهدف (إما القديم أو الجديد كاملًا).
- إعادة المحاولة على `EPERM/EACCES/EBUSY` (3 محاولات مع backoff 50–150ms): هذا هو السبب الجذري لتذبذب `phase2.11 F2` و`orchestrator G` تحت الحمل المتوازي (نافذة قفل Windows/Defender على الوجهة المكتوبة حديثًا) — تكررت الأعطال في `full1` واختفى تمامًا بعد الإصلاح في `full2/full3/full4`.
- لا `fsync` على المجلد بعد rename: حدوثيّة إدخال الدليل عند انقطاع الطاقة أعمق — موثقة كحد معتمد (القصد التعاقدي هو الذرّية لا دفترية الطاقة).

## 7. الملاحظة 2 — audit

- ذيل الانهيار (سطر أخير ناقص غير منتهٍ) يُسقَط من القائمة ويُحتسب في `crashTailDropped` ولا يفشل `verify` — لم يُسجَّل سجل كامل أصلًا؛ الإلحاق التالي يستأنف من آخر سجل كامل (seq/prevHash مستمران).
- تلف في المنتصف أو إعادة ترتيب (فحص `seq` على آخر سطر مقروء أيضًا — إصلاح من التدقيق) → `corrupted`؛ `read()=[]`؛ `verify()=false`؛ `append()` يرمي `audit_trail_corrupted:<taskId>`.
- `appendLocks` (mutex لكل مهمة): 20 إلحاقًا متوازيًا تعطي seq 1..20 فريدة وسلسلة صحيحة.

## 8. الملاحظة 3 — executor/state (نقطة الالتزام)

- التسلسل لكل عقدة: saveState(inFlight) ← استدعاء المزود ← آثار trace/memory/audit ← saveState(اكتمال العقدة)؛ ثم saveState(completed) أخيرًا.
- أي فشل في مخزن جانبي (تدقيق/ذاكرة/أثر) يُسجَّل في `state.warnings` (يُحفظ ذرّيًا في الحالة نفسها) ويظهر في `status` — لا يحجب نتيجة المهمة أبدًا (اختبار "broken side store": مهمة تكتمل رغم كسر مخزن التدقيق بتحويل مساره إلى مجلد).
- الانهيار يترك `running`+`inFlight` قديمًا → `interruptedTaskScan` يعرّفه؛ لا استئناف تلقائي؛ إعادة التشغيل اليدوي عبر `execute` (أو CLI `task`) تحدّث marker وتكمل (اختبار يُعاد فيه تنفيذ مهمة "منهارة").

## 9. الملاحظة 4 — workspace/manifest/doctor/CLI

- `cleanStaleTasks`: حارس نشاط يعتمد على عمر marker (10 دقائق) — مهمة قيد التنفيذ الآن تُحفظ حتى مع `--all`؛ `removedStaleTmp` يزيل فقط `.tmp` الأقدم من ساعة (اليتيمة من انهيار كتابة ذرّية).
- `upgradeWorkspace`: يتحقق (JSON صالح + taskId مطابق للمجلد) لكل مجلد مهمة؛ أي خطأ → لا التزام ولا حذف؛ إعادة تشغيله no-op؛ لا يلمس الحالة المصدرية (اختبار: byte-identical).
- `doctor`: FAIL على `Task state` عند المتقطعة (يُلزم القرار)، وترقية تلقائية مع تأكيد على `State manifest`.

## 10. نتائج الاختبارات (27 اختبارًا جديدًا — tests/phase6_persistence.test.ts)

- AC1 (5): لا ملفات tmp بعد الكتابة؛ قراءة صارمة؛ تمييز المفقود؛ تمزق مُكتشف؛ 25 استبدالًا ذرّيًا متتاليًا سليمة.
- AC2 (3): ذيل الانهيار يسلم و`verify` صحيح والإلحاق يستمر (seq 4)؛ تلف المنتصف → قراءة فارغة + verify كاذب + append يرمي؛ إعادة ترتيب → تلف (بعد إصلاح فحص آخر سطر).
- AC3 (3): marker قبل أي استدعاء مزود (بوابة تتحكم بالمزود) ويُصفَّر عند الاكتمال؛ تصفير عند فشل المزود؛ إعادة تشغيل يدوية لمهمة "منهارة" تكمل وتحدّث marker.
- AC4 (1): فصل المتقطعة (قديمة/بلا marker) عن النشطة (طازجة).
- AC5 (2): لا حذف للنشطة حتى مع `--all`؛ تنظيف `.tmp` القديمة فقط؛ dryRun لا يحذف.
- AC6 (4): ترقية ذرّية + idempotent + count؛ التلف يمنع الالتزام؛ mismatch يمنع؛ لا إعادة كتابة للحالة المصدرية.
- AC7 (1): إعادة إنشاء كامل للنظام على نفس الجذر — حالة/تدقيق/ذاكرة سليمة بعد "الإقلاع" ومهمة ثانية ناجحة.
- AC8 (4): 20 إلحاق تدقيق متوازي (seq فريدة + verify)؛ 20 سجل ذاكرة متوازي (سليم + verify)؛ 20 سجل فشل متوازي؛ fail-closed عند تلف المخازن.
- AC9 (4): UNKNOWN لا يُختلق عبر مسار تنفيذ كامل (anthropic يبقى quota=null)؛ لا ملفات quota في الـ workspace؛ لا اعتماديات في أي مخزن دائم (redaction شامل في الحالة/الذاكرة/التدقيق/الأثر)؛ `consumeQuota` يرفض UNKNOWN.
- إضافي (1): مخزن جانبي مكسور → إكمال مع `warnings` دائمة على القرص.

النتيجة: **27/27** في الملف، و**736/736** (709 سابقة + 27) في الجولة الكاملة.

## 11. القبول (AC1–AC9) — الأدلة

- AC1 (كتابة ذرّية تتحمل التمزق): ✓ (AC1 + اختبارات الملف الجديد).
- AC2 (ذيل جزئي → verify صحيح؛ تلف المنتصف → verify كاذب؛ append يرمي بعد التلف): ✓ (AC2).
- AC3 (أثناء التنفيذ state.json يحتوي `inFlight`؛ بعد الاكتمال يصفَّر؛ لا استدعاءات إضافية للعقد المكتملة): ✓ (AC3 + resume test).
- AC4 (المهمة المتقطعة يُبلغ عنها doctor وstatus): ✓ (AC4 + دليل `doctor` LIVE أدناه).
- AC5 (clean يحتفظ بالنشطة حتى `--all` ويزيل `.tmp` اليتيمة): ✓ (AC5).
- AC6 (الترحيل: جذر قديم → manifest v1 مع taskCount، الملفات byte-identical؛ إعادة تشغيل no-op؛ مصدر تالف → لا التزام ولا حذف): ✓ (AC6).
- AC7 (استعادة كاملة بعد إعادة تشغيل عبر `createPhase1System` على نفس الجذر): ✓ (AC7).
- AC8 (إلحاق/تسجيل متوازٍ مسلسل وغير ضائع): ✓ (AC8).
- AC9 (لا اختلاق حداثة: UNKNOWN يبقى UNKNOWN؛ لا اعتماديات في الملفات): ✓ (AC9).

## 12. أدوات التحقق (Validation)

- `npm test` (tests/*.test.ts): **736/736** (171 Suite، 0 فشل/تخطي) — ثلاث جولات كاملة متتالية خضراء من workspace نظيف.
- `npm run doctor`: خروج 0 — "النظام جاهز للعمل محليا." مع `[OK] Task state: لا مهام قيد التنفيذ أو متقطعة.` و`[OK] State manifest: تم الترقية إلى الإصدار 1 — 0 مهمة موثقة.` (على workspace نظيف)، ونفس النجاح على workspace ملوَّث بعد الاختبارات (المتقطعة 0 بفضل تنظيف `edge_cases`).
- `npm run check:secrets` (= `doctor --strict`): خروج 0.
- `npm run test:integration`: 5 مجموعات SKIP (لا مفاتيح حية) — خروج 0.
- `workspace/`: صفر إدخالات بعد التنظيف النهائي (المهام المؤقتة للاختبار كلها في tmpdir؛ `corrupted_task_test` أصبح يزيل نفسه).
- فحص متبقيات: لا مجلدات `running`/`interrupted` ولا `.tmp` في الـ workspace بعد الجولات الكاملة.

## 13. قرارات التصميم (الخيارات المعمول بها)

- **البقاء على ملفات؛ رفض SQLite** (كما في الخطة): لا ثوابت عبر السجلات؛ مستخدم واحد؛ لا سطح فشل جديد.
- **لا تشفير**: بعد redaction لا توجد أسرار في المخازن؛ لا مصدر مفاتيح بدون خزنة.
- **الـ quota/الحسابات لا تُستدام**: اختلاق الحداثة أسوأ من UNKNOWN؛ الحساب يُبنى من المزودين عند كل إقلاع.
- **الحالة = نقطة الالتزام** فوق المخازن الجانبية: الآثار قبل `saveState` وبأخطاء مبتلَعة وموثّقة (warnings).
- **لا استئناف تلقائي للمتقطعة**: التعرّف + قرار بشري؛ الأتمتة خطر التكرار الخارجي.
- **multi-process على نفس المهمة**: قيد معلن ومقصود (آخر كاتب يفوز؛ الحارس حيث يكون رخيصًا — clean).

## 14. الاعتبارات الأمنية

- `check:secrets` (strict) أخضر؛ لا قيم مفاتيح تُطبع (اختبار CLI3 بجذر معزول).
- كل كتابة في المخازن الدائمة تمر عبر `redactSecrets`؛ اختبار يضع اعتمادية مزيفة في الذاكرة والتدقيق ويفحص كل ملفات الجذر — لا تسرّب.
- الـ manifest (`.ai-os/manifest.json`) يعرض version/timestamps/taskCount فقط — لا بيانات اعتماد.
- `warnings` تُعرض في CLI بعد redaction.
- اختبارات doctor المعزولة تستخدم مفاتيح وهمية فقط في tmpdir وتُنظَّف.

## 15. الاستنتاج

**COMPLETE WITH ACCEPTED LIMITATIONS** — كل أهداف Phase 6 محققة (736/736؛ doctor/check:secrets خروج 0؛ integration SKIP بسبب غياب مفاتيح حية) مع قرارات أُثبتت بالدليل (رفض SQLite، لا تشفير، لا استدامة للـ quota). الحدود المقبولة موثقة: تنفيذ متزامن لنفس المهمة عبر عمليات (آخر كاتب يفوز — لا قفل عبر العمليات)، لا fsync على المجلدات (الذرّية لا دفترية الطاقة)، أتمتة التعرّف على المتقطعة تتطلب تدخلًا يدويًا للاستئناف، وعرض `status` يحسب ملفات الجذر (تدقيق/ذاكرة/فشل) ضمن عدد الإدخالات (سلوك قديم تجميلي خارج نطاق Phase 6).

## المطلوب في نهاية Phase 6

لا SQLite، لا تشفير، لا استدامة للـ quota/الحسابات (UNKNOWN يبقى UNKNOWN). ما بقي كخيارات مستقبلية (وليس ملزمًا هنا): تشفير المخازن عند توفر خزنة مفاتيح، قفل عبر العمليات للمهام المشتركة، وتوثيق قرارات المتقطعة (mark كـ interrupted/ملغاة) عبر واجهة CLI.
