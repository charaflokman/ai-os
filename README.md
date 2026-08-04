# AI OS

نظام محلي تجريبي لإدارة مهام متعددة الوكلاء، مع سياسات مزودين، quota، routing، state recovery، وtracing محلي.  
Phase 1 يعمل بـ mocked providers فقط: لا توجد API calls حقيقية، ولا حسابات خارجية، ولا credentials إنتاج.

## التشغيل السريع على Windows

1. افتح مجلد المشروع.
2. شغّل `Start-AI-OS.ps1`.

إذا منع Windows تشغيل السكربت مباشرة، استخدم:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\Start-AI-OS.ps1
```

## أوامر مفيدة

```powershell
npm run doctor
npm test
node src/cli/index.ts task "اكتب تقريرا قصيرا عن خطة اختبار محلية"
node src/cli/index.ts status <taskId>       # حالة المهمة + ملخص الموثوقية (تدقيق/فشل/ذاكرة)
node src/cli/index.ts status --json         # نفس الحالة بصيغة JSON بنسخة schema مستقرة (Phase 8)
node src/cli/index.ts verify --phase2   # التحقق الحي من مزودي Phase 2 (يتطلب مفاتيح API)
node src/cli/index.ts accounts list --phase2 # سجل الحسابات المحلي (أسماء متغيرات البيئة فقط)
node src/cli/index.ts identity             # حالة الهوية والجلسة (Phase 16)
node src/cli/index.ts login                # تسجيل الدخول عبر Google OAuth (Phase 16/17)
npm run test:integration                # اختبارات التكامل الحية (تتخطى تلقائيا بدون مفاتيح)
```

## ما يعمل في Phase 1

- Daily Mission Intake بأسئلة adaptive للطلبات الغامضة.
- CLI-first interface برسائل عربية.
- Human Interface modes: simple, normal, advanced.
- mocked providers فقط.
- policy gates تمنع `PROHIBITED` وتوقف `UNKNOWN`.
- quota simulation: tokens، requests، reset، latency، failures، model availability.
- workflow planning.
- state recovery داخل `workspace/`.
- local tracing مع redaction.
- تقارير مفهومة للمستخدم.
- (Phase 6) durability: كتابة ذرية مع fsync لكل ملفات الحالة، سجل تدقيق مقاوم للعبث (سلسلة SHA-256) مع fail-closed عند التلف، ذاكرة جلسة وسجل فشل ذو كتابة ذرية، marker write-ahead (`inFlight`) قبل أي استدعاء مزود للكشف عن المهام المتقطعة، حماية المهام النشطة من `clean`، وإصدار بيانات (manifest) قابل للترقية.

## الخصوصية

- `private/` مستبعد من Git (مجلد محلي خاص بالمستخدم).
- `.env` مستبعد من Git.
- لا تضع passwords أو API keys أو OAuth tokens داخل الملفات.
- Phase 6: كل سجل تدقيق/ذاكرة/فشل يمر عبر `redactSecrets` قبل الكتابة — لا تُخزَّن مفاتيح في أي مخزن دائم، والـ quota تبقى في الذاكرة فقط (UNKNOWN يبقى UNKNOWN).
- Phase 16/17: سجل الحسابات في `.ai-os/accounts.json` يحفظ **أسماء متغيرات البيئة فقط** (مثل `GEMINI_API_KEY`)، وليس القيم نفسها. القيم تبقى في البيئة فقط، أو في مخزن الأسرار `.ai-os/secretstore/` (DPAPI مشفر على Windows أو ذاكرة فقط بدون تخزين). تدفق المفاتيح: بيئة/مخزن أسرار ← ذاكرة العملية ← لا يُكتب أبداً إلى أي ملف حالة/تدقيق/تتبع.
- الخدمة لا تملك مفاتيح API فعلية على هذا الجهاز؛ كل الفحوص الحية تتخطى بأمانة (`SKIP`) بدلاً من ادعاء النجاح.
