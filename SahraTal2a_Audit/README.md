# أوديت منتج سهرة طلقة (SahraTal2a): نوفمبر ٢٠٢٦

- `SahraTal2a_Master_Audit.xlsx`: ١٣ شيت (الملخص التنفيذي، المنافسين، الفجوات، تقييم الألعاب بالمعادلات، أفكار التطوير، UX، QA، سيكولوجية اللاعب، الاحتفاظ والنمو، خطة التطوير، المؤشرات، خطة اختبار المستخدمين، الأدلة والمصادر).
- `SahraTal2a_Product_Audit_Report.docx`: التقرير المكتوب (١١ صفحة).
- `evidence/`:
  - `screenshots/games/` و`screenshots/sheets/`: كل لعبة من الـ٣٠ (الشرح، البداية، اللعب، النتيجة) على Pixel 5 وiPhone SE (الجيل الأول).
  - `screenshots/e2e-local/` و`screenshots/e2e-live/`: سهرة كاملة بشاشة كبيرة و٤ موبايلات، محليًا وعلى الموقع الحي (أوضة اختبار خاصة).
  - `screenshots/basra/` و`screenshots/fold-*`: البصرة وفحص المقاسات.
  - `competitors/` و`compare-home-playshotgun-vs-sahra.jpg`: مقارنة الواجهة.
  - `qa-websocket-results*.json` و`axe-and-perf-*.json` و`fold-check.json` و`tour-*.json` و`npm-test.txt`: نتائج الاختبارات.
  - `logs/`: سجلات الجولة والسهرة، ونتائج الحِمل المحلي، وnpm audit.
  - `simulation/`: محاكاة عدالة النقط (لكل لعبة ولسهرة كاملة).
  - `scripts/`: سكريبتات الاختبار المؤقتة (Playwright وWebSocket والمحاكاة). محتاجة سيرفر محلي على المنفذ 8799 ومجلد `node_modules` الخاص بالمشروع.

ملاحظة الرفع على Git: اللقطات الخام لكل لعبة (`evidence/screenshots/games/`، حوالي ٨٣ ميجا) واللقطات الدورية من السهرة (`30-phone-*`) مش مرفوعة، عشان حجم الريبو ما يكبرش. نفس اللقطات موجودة مجمّعة في `evidence/screenshots/sheets/`، ولو احتجت الخام، شغّل `evidence/scripts/tour.cjs` تاني.

ملاحظات: التقييمات تحليلية ومش نتيجة اختبار مستخدمين. اختبارات الحِمل اتعملت محليًا فقط. ما اتعدّلش أي كود في المنتج.
