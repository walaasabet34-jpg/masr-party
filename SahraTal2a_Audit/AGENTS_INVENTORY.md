# الأدوات المتاحة فعليًا وتوزيع التخصصات (اتفحصت ٢٩/١١/٢٠٢٦)

## الموجود في البيئة
- **Agents عامة:** `Plan` (تخطيط ومعمارية، قراءة فقط)، `Explore` (بحث قراءة فقط)، `general-purpose`، `web-fetch`، `claude-code-guide`.
- **Agents من plugins مش متعلقة بالمشروع:** marketing، searchfit-seo، adspirer، activecampaign. **مش هتستخدم.**
- **مفيش** custom agents في الريبو (`.claude/agents`) ولا على مستوى المستخدم.
- **Skills مفيدة:** `code-review`، `security-review`، `simplify`، `frontend-design`، `xlsx`، `docx`، `run`.
- **أدوات موجودة:** Playwright 1.63 + Chromium، وaxe-core 4.10.2 (مؤقت خارج الريبو)، وRender API (قراءة)، وPostHog (مفيش صلاحية وصول).

## توزيع التخصصات المطلوبة على المتاح

| التخصص المطلوب | اللي هيتستخدم فعليًا | النموذج |
|---|---|---|
| Software Architect | `Plan` | Sonnet (Opus للقرارات المعمارية الكبيرة بس) |
| Backend / Performance / Security Auditor | `general-purpose` بتعليمات مركزة لكل مهمة + skill `security-review` على الـdiff | Sonnet |
| Frontend / UX-UI | المساعد الرئيسي + skill `frontend-design` عند الحاجة | — |
| QA Engineer | `general-purpose` لكتابة/تشغيل الاختبارات + سكريبتات `evidence/scripts` | Sonnet؛ Haiku للتشغيل المتكرر |
| DevOps | المساعد الرئيسي (CI وRender API) | — |
| Code Reviewer | skill `code-review` + `Plan` كمراجع مستقل | Sonnet/Opus |
| Game Designer / Data Analyst | المساعد الرئيسي (النتائج موجودة في الأوديت) | — |

## قواعد التشغيل
- Subagent بس لما يوفّر توكنز أو يدّي مراجعة مستقلة. المهام الصغيرة يعملها المساعد الرئيسي مباشرة.
- كل Subagent ياخد الملفات المتعلقة بمهمته بس ويرجّع ملخص (نتائج، أدلة، ملفات، توصيات، مخاطر).
- ممنوع تثبيت agents أو MCP أو مكتبات جديدة من غير موافقة.

## سجل الاستخدام
| المرحلة | الـSubagent | المهمة | النموذج |
|---|---|---|---|
| تخطيط المرحلة ١ | `Plan` | مراجعة مستقلة لخطة المرحلة ١ مقابل الكود (من غير تعديل): ١٠ ملاحظات، كلها اتطبقت | Sonnet |
| تنفيذ المرحلة ١، دفعة ٣ | `Plan` | مراجعة كود مستقلة للـdiff (الشبكة والتوقيت): مفيش أخطاء انهيار، و٧ ملاحظات اتطبق منها ٥ | Sonnet |
