# إعداد ونشر متجر لمسة عبر GitHub Actions

## 1) المستودع والنشر
- ارفع محتويات هذه الحزمة إلى مستودع GitHub خاص.
- تأكد من وجود ملف `.github/workflows/lamsa-netlify.yml` في المستودع.
- أضف `NETLIFY_SITE_ID` و`NETLIFY_AUTH_TOKEN` في GitHub → Settings → Secrets and variables → Actions.
- عند الدفع إلى `main`، ينفذ GitHub Actions الاختبارات أولاً ثم ينشر مجلد `public` ووظائف `netlify/functions` إلى Netlify.
- لا تستخدم GitLab CI في هذا الإصدار.

## 2) متغيرات Netlify المطلوبة
أبقِ مفاتيح الخدمات على الخادم فقط، ولا تضعها في `public` أو في ملفات JavaScript:

- `LAMSA_ADMIN_PIN`: رمز دخول المالك الذي اعتمده صاحب المتجر.
- `LAMSA_ADMIN_EMAIL`: بريد المالك المسجل في جدول `owner_permissions`، لا يظهر في شاشة الدخول.
- `LAMSA_SESSION_SECRET`: سر عشوائي لا يقل عن 32 حرفاً.
- `SUPABASE_URL`
- `SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`

دخول لوحة الإدارة أصبح برمز PIN فقط. لكن التحقق الخلفي ما زال يتأكد من وجود سجل مالك مفعّل في `owner_permissions`، ويصدر جلسة موقعة قابلة للإبطال. لا تحذف هذا التحقق ولا تضع الرمز داخل ملفات الواجهة.

## 3) إشعارات Push
أنشئ مفاتيح VAPID بالأمر:
`npx web-push generate-vapid-keys`

أضف إلى Netlify:
- `VAPID_PUBLIC_KEY`
- `VAPID_PRIVATE_KEY`
- `VAPID_SUBJECT` مثل `mailto:admin@your-domain.com`

بعد النشر، يضغط العميل «تفعيل الإشعارات» ويوافق من المتصفح. يستطيع المالك إرسال إعلان من لوحة الإدارة إلى الأجهزة التي اشتركت فقط. لا يمكن إجبار جهاز لم يمنح الإذن على استقبال Push. يدعم iPhone الإشعارات للويب وفق إصدارات iOS المدعومة، وعادةً بعد إضافة الموقع إلى الشاشة الرئيسية.

## 4) WhatsApp Business Cloud API
لإرسال رسائل الطلبات والحالات تلقائياً، أضف:
- `WHATSAPP_CLOUD_API_TOKEN`
- `WHATSAPP_PHONE_NUMBER_ID`
- `WHATSAPP_API_VERSION`
- `WHATSAPP_ORDER_TEMPLATE`
- `WHATSAPP_STATUS_TEMPLATE`
- `WHATSAPP_TEMPLATE_LANGUAGE` (افتراضياً `ar`)

يجب أن يكون رقم WhatsApp Business مهيأً في Meta، وأن تكون قوالب الرسائل معتمدة ومطابقة لمتغيرين في قالب استلام الطلب (رقم الطلب والإجمالي) ومتغيرين في قالب الحالة (رقم الطلب والحالة). إذا لم تُضبط هذه المتغيرات، يبقى رابط WhatsApp اليدوي الحالي متاحاً ولا يُدّعى أن الإرسال الآلي يعمل.

## 5) قاعدة البيانات والتحليلات والفواتير والسندات
تستخدم التحليلات جدول `customer_analytics_events`. يجب تطبيق الترحيلات السابقة بالترتيب. قبل النشر خذ نسخة احتياطية ثم نفّذ `supabase/migrations/20261210_lamsa_390_auto_documents.sql` لإضافة رقم الفاتورة التلقائي ورقم سند القبض. لا تطبق الترحيل على قاعدة إنتاج قبل النسخ الاحتياطي.

## 6) الفحص
نفّذ:
`npm install`
`npm run check`

نجحت الاختبارات المحلية في هذه الحزمة. لم يتم الاتصال بحساب GitHub أو Netlify أو Supabase أو Meta ولم يتم تنفيذ نشر حي من هذه البيئة.
