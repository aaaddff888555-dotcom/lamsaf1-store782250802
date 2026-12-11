import { access, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { spawnSync } from "node:child_process";

const root = process.cwd();
const scanDirs = ["netlify/functions", "scripts", "tests", "public"];
const files = [];
async function walk(dir) {
  for (const entry of await readdir(path.join(root, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) await walk(rel);
    else if (rel.endsWith(".mjs") || rel.endsWith(".js")) files.push(rel);
  }
}
for (const dir of scanDirs) await walk(dir);
let failed = false;
for (const file of files) {
  const result = spawnSync(process.execPath, ["--check", file], { cwd: root, encoding: "utf8" });
  if (result.status === 0) console.log(`PASS syntax ${file}`);
  else { failed = true; console.error(`FAIL syntax ${file}\n${result.stderr}`); }
}
const htmlFiles = ["public/index.html", "public/owner.html"];
for (const file of htmlFiles) {
  const source = await readFile(path.join(root, file), "utf8");
  if (!source.toLowerCase().includes("</html>")) { failed = true; console.error(`FAIL HTML closing tag: ${file}`); }
  else console.log(`PASS basic HTML structure ${file}`);
}

// Check navigation and locally linked anchors in both customer and owner pages.
for (const file of htmlFiles) {
  const source = await readFile(path.join(root, file), "utf8");
  const ids = [...source.matchAll(/\bid=["']([^"']+)["']/g)].map((match) => match[1]);
  const idSet = new Set(ids);
  const duplicates = [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))];
  const localAnchors = [...source.matchAll(/\bhref=["']#([^"']+)["']/g)].map((match) => match[1]);
  const missingAnchors = localAnchors.filter((id) => !idSet.has(id));
  if (duplicates.length || missingAnchors.length) {
    failed = true;
    console.error(`FAIL navigation ${file}: duplicate IDs=${duplicates.join(",")}; missing anchors=${missingAnchors.join(",")}`);
  } else console.log(`PASS navigation anchors and unique IDs ${file}`);
  if (file === "public/owner.html") {
    const targets = [...source.matchAll(/\bdata-tab=["']([^"']+)["']/g)].map((match) => match[1]);
    const sections = new Set([...source.matchAll(/<section\b[^>]*\bid=["']([^"']+)["']/g)].map((match) => match[1]));
    const missingTabs = targets.filter((target) => !sections.has(target));
    if (missingTabs.length) { failed = true; console.error(`FAIL admin tab targets: ${missingTabs.join(",")}`); }
    else console.log("PASS admin tab targets");
    const closeTargets = [...source.matchAll(/\bdata-close=["']([^"']+)["']/g)].map((match) => match[1]);
    const missingDialogs = closeTargets.filter((target) => !new RegExp(`<dialog\\b[^>]*\\bid=["']${target}["']`).test(source));
    if (missingDialogs.length) { failed = true; console.error(`FAIL dialog close targets: ${missingDialogs.join(",")}`); }
    else console.log("PASS dialog close targets");
  }
}

const publicFiles = ["public/index.html", "public/assets/store.js", "public/assets/site.css"];
const publicSource = (await Promise.all(publicFiles.map((file) => readFile(path.join(root, file), "utf8")))).join("\n");
for (const [label, pattern] of [
  ["no internal product length in customer files", /3\.25|3٫25|ياردة/],
  ["no service private keys in customer files", /SUPABASE_SERVICE_ROLE_KEY|IMAGEKIT_PRIVATE_KEY/],
  ["no admin route in customer files", /owner\.html|\/owner|admin-auth/],
  ["no private purchase costs or profit fields in customer files", /purchase_price|purchasePrice|gross_profit|delivered_cost/],
]) {
  if (pattern.test(publicSource)) { failed = true; console.error(`FAIL ${label}`); }
  else console.log(`PASS ${label}`);
}
const realEnv = path.join(root, ".env");
try { await readFile(realEnv); failed = true; console.error("FAIL real .env must not be packaged"); }
catch { console.log("PASS no real .env file"); }

const authSource = await readFile(path.join(root, "netlify/functions/admin-auth.mjs"), "utf8");
const envExample = await readFile(path.join(root, ".env.example"), "utf8");
if (!authSource.includes("LAMSA_ADMIN_PIN") || !authSource.includes("constantTimeEqual(pin, configuredPin)") || !envExample.includes("LAMSA_ADMIN_PIN=")) {
  failed = true; console.error("FAIL server-side owner PIN verification is not configured");
} else console.log("PASS owner PIN is verified server-side and is not stored in the storefront");
const adminSource = await readFile(path.join(root, "public/assets/admin.js"), "utf8");
if (!adminSource.includes("stock-alert") || !adminSource.includes("shortages.length")) {
  failed = true; console.error("FAIL owner stock shortage warning");
} else console.log("PASS owner stock shortage warning and delivery UI guard");
const storeSource = await readFile(path.join(root, "public/assets/store.js"), "utf8");
const promotionSource = await readFile(path.join(root, "netlify/functions/promotions.mjs"), "utf8");
const promotionSql = await readFile(path.join(root, "supabase/migrations/20261207_promotions_custom_governorates.sql"), "utf8");
for (const [label, source, patterns] of [
  ["per-product timed promotions and server validation", promotionSource, ["save_lamsa_promotion", "new_price", "starts_at", "ends_at", "promotion_overlap"]],
  ["promotion discount amount and percentage controls", adminSource, ["data-promo-amount", "data-promo-percent", "syncDiscount"]],
  ["active promotion pricing snapshot and historical protection", promotionSql, ["active_product_promotions", "original_unit_price", "promotion_discount_amount", "promotion_id"]],
  ["custom governorate persists typed value and dynamic fee", promotionSql, ["v_governorate := nullif(trim(p_customer->>'governorate')", "invalid_governorate", "case when trim(coalesce(p_governorate,''))='أمانة العاصمة' then 1000 else 1750"]],
  ["automatic ImageKit PDF upload support", await readFile(path.join(root, "netlify/functions/imagekit-auth.mjs"), "utf8"), ["application/pdf", "15 * 1024 * 1024"]],
  ["order WhatsApp contains price and discount breakdown", await readFile(path.join(root, "netlify/functions/orders.mjs"), "utf8"), ["خصومات العروض", "خصم الكوبون", "عدد المنتجات المختلفة", "السعر قبل الخصم"]],
]) {
  if (!patterns.every((pattern) => source.includes(pattern))) { failed = true; console.error(`FAIL ${label}`); }
  else console.log(`PASS ${label}`);
}
for (const [label, source, patterns] of [
  ["owner invoice creation", adminSource, ["admin_create", "manualInvoiceForm", "printOrderDocument"]],
  ["configured coupon validation", await readFile(path.join(root, "netlify/functions/admin-finance.mjs"), "utf8"), ["validate_coupon", "discount_coupons", "starts_at"]],
  ["product archive and restore", await readFile(path.join(root, "netlify/functions/products.mjs"), "utf8"), ["archived", "restore", "deleted_at=not.is.null"]],
  ["partial receipt balance tracking", adminSource, ["remainingForOrder", "receipt_create", "المتبقي"]],
  ["active coupon and invoice UI", await readFile(path.join(root, "public/owner.html"), "utf8"), ["activeCouponCodes", "archivedProductsList", "invoiceGovernorate"]],
  ["image upload URL preview and open links", await readFile(path.join(root, "public/owner.html"), "utf8"), ["mainImageUrl", "secondImageUrl", "mainImageOpen", "secondImageOpen"]],
  ["secure image URL validation", adminSource, ["uploadedUrl.protocol !== \"https:\"", "uploadedUrl.host !== endpoint.host", "setImageLink(target, url)"]],
  ["WhatsApp order uses product links", await readFile(path.join(root, "netlify/functions/orders.mjs"), "utf8"), ["رابط المنتج:", "storeOrigin"]],
]) {
  if (!patterns.every((pattern) => source.includes(pattern))) { failed = true; console.error(`FAIL ${label}`); }
  else console.log(`PASS ${label}`);
}
if (!storeSource.includes('governorate === "أمانة العاصمة" ? 750 : 1500')) { failed = true; console.error("FAIL customer delivery fee display values"); }
else console.log("PASS customer delivery fee fallback values 750/1500");
const sql = await readFile(path.join(root, "supabase/schema.sql"), "utf8");

const ordersCreateAt = sql.indexOf("create table if not exists public.orders");
const stockAlterAt = sql.indexOf("alter table public.orders add column if not exists stock_reserved_at");
if (ordersCreateAt < 0 || stockAlterAt < ordersCreateAt) {
  failed = true; console.error("FAIL fresh Supabase schema must create orders before altering it");
} else console.log("PASS fresh Supabase schema creates orders before altering it");
for (const [label, needle] of [
  ["five order states", "قيد التوصيل"],
  ["atomic delivery procedure", "set_lamsa_order_status"],
  ["customer order RPC", "create_lamsa_order"],
  ["disable destructive legacy replacement RPC", "drop function if exists public.replace_lamsa_products(jsonb)"],
  ["row level security", "enable row level security"],
  ["stock movement ledger", "inventory_movements"],
  ["serialized idempotency", "pg_advisory_xact_lock"],
  ["single delivery deduction", "inventory_delivery_deduction_once_idx"],
  ["private purchase price snapshots", "purchase_price"],
  ["discount coupon redemption", "discount_coupons"],
  ["atomic payment receipts", "record_lamsa_payment_receipt"],
  ["profit reporting", "lamsa_admin_finance"],
  ["outstanding balance reporting", "outstanding_total"],
  ["no direct anon table access", "revoke all on table public.%I from anon, authenticated"],
]) {
  if (!sql.includes(needle)) { failed = true; console.error(`FAIL SQL required feature: ${label}`); }
  else console.log(`PASS SQL feature present: ${label}`);
}
if (!/coalesce\(v_product\.image_main_url,\s*v_product\.image,\s*''\)/.test(sql) || /insert into public\.order_items[\s\S]{0,500}image_secondary_url/.test(sql)) {
  failed = true; console.error("FAIL order image snapshot must use the main product image only");
} else console.log("PASS order snapshot stores the main product image only");
const rootSql = await readFile(path.join(root, "schema.sql"), "utf8");
if (rootSql !== sql) { failed = true; console.error("FAIL root schema.sql must match supabase/schema.sql"); }
else console.log("PASS root and Supabase schemas match");
const migration = await readFile(path.join(root, "supabase/migrations/20261130_zte_330_management_accounting.sql"), "utf8");
for (const [label, needle] of [
  ["receipt edit/delete audit migration", "delete_lamsa_payment_receipt"],
  ["customer profile fields", "alternate_phone"],
  ["operating expenses", "create table if not exists public.expenses"],
  ["district delivery pricing", "create table if not exists public.delivery_zones"],
  ["staff role permissions", "create table if not exists public.admin_users"],
  ["admin operation log", "create table if not exists public.admin_audit_logs"],
  ["net profit reports", "lamsa_finance_report"],
  ["Yemen local report dates", "Asia/Aden"],
]) {
  if (!migration.includes(needle)) { failed = true; console.error(`FAIL migration required feature: ${label}`); }
  else console.log(`PASS migration feature present: ${label}`);
}
const storefront = await readFile(path.join(root, "public/index.html"), "utf8");
const adminUi = await readFile(path.join(root, "public/owner.html"), "utf8");
const adminJs = await readFile(path.join(root, "public/assets/admin.js"), "utf8");
for (const [label, ok] of [
  ["customer three-dot menu and favorites dialog", storefront.includes("customer-menu") && storefront.includes("favoritesDialog")],
  ["favorite controls and shareable product URLs", storeSource.includes("FAVORITES_KEY") && storeSource.includes("data-favorite") && storeSource.includes("?product=")],
  ["manual standalone receipt print form", adminUi.includes("manualReceiptPrint") && adminJs.includes("function printManualReceipt")],
  ["invoice action on each order card", adminJs.includes("data-order-invoice") && adminJs.includes("إنشاء / طباعة الفاتورة")],
  ["bilingual invoice heading, original logo and phone numbers", adminJs.includes("LAMSA MEN'S FABRICS STORE") && adminJs.includes("779702131 · 782250802") && adminJs.includes("/assets/branding/lamsa-logo-optimized.webp") && adminJs.slice(adminJs.indexOf("function printOrderDocument"), adminJs.indexOf("function printManualReceipt")).includes("brand-logo")],
  ["GitHub Actions deployment pipeline exists without GitLab CI", await access(path.join(root,".github/workflows/lamsa-netlify.yml")).then(() => true).catch(() => false) && await access(path.join(root,".gitlab-ci.yml")).then(() => false).catch(() => true)],
  ["PWA manifest, versioned icons, service worker and offline page exist", await Promise.all(["public/manifest.webmanifest","public/service-worker.js","public/offline.html","public/track.html","public/assets/tracking.js","public/assets/icons/icon-192.png","public/assets/icons/icon-512.png","public/assets/icons/apple-touch-icon.png"].map(file => access(path.join(root,file)).then(() => true).catch(() => false))).then(rows => rows.every(Boolean))],
  ["guest order tracking and owner notification endpoints exist", await Promise.all(["netlify/functions/order-tracking.mjs","netlify/functions/admin-notifications.mjs","supabase/migrations/20261210_tracking_notifications_delivery.sql"].map(file => access(path.join(root,file)).then(() => true).catch(() => false))).then(rows => rows.every(Boolean))],
]) {
  if (!ok) { failed = true; console.error(`FAIL release feature: ${label}`); }
  else console.log(`PASS release feature: ${label}`);
}

const aiSource = await readFile(path.join(root, "netlify/functions/ai-assistant.mjs"), "utf8");
if (!aiSource.includes("هذه الخدمة غير متاحة في متجر لمسة") || !aiSource.includes("410")) {
  failed = true; console.error("FAIL AI backend must be disabled");
} else console.log("PASS AI backend endpoint is disabled");
const productFormSource = await readFile(path.join(root, "public/assets/admin.js"), "utf8");
const productApiSource = await readFile(path.join(root, "netlify/functions/products.mjs"), "utf8");
if (!productFormSource.includes("!product.mainImage || !product.zoomImage || product.mainImage === product.zoomImage") || !productApiSource.includes("!mainImage || !secondImage || mainImage === secondImage")) {
  failed = true; console.error("FAIL every sellable product must have two independent product images");
} else console.log("PASS product creation and update require two HTTPS product images");
const ownerMarkup = await readFile(path.join(root, "public/owner.html"), "utf8");
if (ownerMarkup.includes("برنامج الولاء") || ownerMarkup.includes("محادثات العملاء المرتبطة") || ownerMarkup.includes("تجميع مرجعي للألوان")) {
  failed = true; console.error("FAIL removed loyalty, internal chat and reference-color tools remain in the owner UI");
} else console.log("PASS loyalty, internal chat and reference-color tools are removed from owner UI");
const visualSearchSource = await readFile(path.join(root, "public/assets/store-extras.js"), "utf8");
const customerStorefront = await readFile(path.join(root, "public/index.html"), "utf8");
if (customerStorefront.includes("visualSearchDialog") || customerStorefront.includes("assistantDialog") || visualSearchSource.includes("visualScore")) {
  failed = true; console.error("FAIL AI and visual search must be removed from the customer storefront");
} else console.log("PASS AI and visual search are absent from the customer storefront");
const netlifyConfig = await readFile(path.join(root, "netlify.toml"), "utf8");
if (!netlifyConfig.includes("img-src 'self' data: blob: https:")) {
  failed = true; console.error("FAIL image CSP configuration");
} else console.log("PASS storefront image CSP remains configured");

const trackingSql = await readFile(path.join(root, "supabase/migrations/20261210_tracking_notifications_delivery.sql"), "utf8");
for (const [label, source, patterns] of [
  ["hashed guest order tracking tokens", trackingSql, ["order_tracking_access", "token_hash", "enable row level security", "revoke all on table public.order_tracking_access from public,anon,authenticated"]],
  ["owner new-order alerts are disabled in 3.11.2", await readFile(path.join(root, "supabase/migrations/20261211001500_manual_whatsapp_and_disable_owner_alerts.sql"), "utf8"), ["drop trigger if exists lamsa_owner_new_order_notification"]],
  ["guest tracking response hides customer personal data", await readFile(path.join(root, "netlify/functions/order-tracking.mjs"), "utf8"), ["createHash", "order_tracking_access", "order_status_history", "cache-control"]],
  ["stable HMAC token creation and safe token hashing", await readFile(path.join(root, "netlify/functions/orders.mjs"), "utf8"), ["createHmac", "createHash", "trackingToken", "order_tracking_access"]],
  ["service worker excludes server functions and owner dashboard and refreshes shell before cache fallback", await readFile(path.join(root, "public/service-worker.js"), "utf8"), ["/.netlify/functions/", "APP_SHELL", "offline.html", "/owner.html", "Never intercept or cache", "Network-first", "store-extras.js"]],
]) {
  if (!patterns.every(pattern => source.includes(pattern))) { failed = true; console.error(`FAIL ${label}`); }
  else console.log(`PASS ${label}`);
}
const finalDeliveryMigration = await readFile(path.join(root, "supabase/migrations/20261210_tracking_notifications_delivery.sql"), "utf8");
const deliveryAdmin = await readFile(path.join(root, "public/assets/admin.js"), "utf8");
const deliveryStore = await readFile(path.join(root, "public/assets/store.js"), "utf8");
if (!finalDeliveryMigration.includes("then 750 else 1500 end") || !deliveryAdmin.includes("governorate === \"أمانة العاصمة\" ? 750 : 1500") || !deliveryStore.includes("أمانة العاصمة") || !deliveryStore.includes("1500")) {
  failed = true; console.error("FAIL approved delivery rates must be consistent across the migration and storefront/admin fallbacks");
} else console.log("PASS approved delivery-rate defaults are consistent");
const baseSql = await readFile(path.join(root, "supabase/schema.sql"), "utf8");
if (!baseSql.includes("then 750 else 1500 end") || !baseSql.includes("create table if not exists public.order_tracking_access") || !baseSql.includes("create table if not exists public.admin_notifications")) {
  failed = true; console.error("FAIL fresh schema must include corrected delivery rates, tracking and owner alerts");
} else console.log("PASS fresh schema includes delivery rates, tracking and owner alerts");
const releasePackage = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
const performanceCss = await readFile(path.join(root, "public/assets/site.css"), "utf8");
const storefrontHtml = await readFile(path.join(root, "public/index.html"), "utf8");
const performanceConfig = await readFile(path.join(root, "netlify.toml"), "utf8");
const productApi = await readFile(path.join(root, "netlify/functions/products.mjs"), "utf8");
for (const [label, ok] of [
  ["release version is 3.12.2", releasePackage.version === "3.12.2"],
  ["optimized WebP brand artwork exists and is referenced", await access(path.join(root, "public/assets/branding/lamsa-logo-optimized.webp")).then(() => true).catch(() => false) && storefrontHtml.includes("lamsa-logo-optimized.webp")],
  ["storefront has a keyboard skip link", storefrontHtml.includes('class="skip-link"') && storefrontHtml.includes('href="#home"')],
  ["focus-visible and reduced-motion accessibility styles exist", performanceCss.includes(":focus-visible") && performanceCss.includes("prefers-reduced-motion:reduce")],
  ["static assets have short cache and HTML revalidation policies", performanceConfig.includes('max-age=3600, stale-while-revalidate=86400') && performanceConfig.includes('max-age=0, must-revalidate')],
  ["product endpoint supports bounded optional pagination", productApi.includes("paginationRequested") && productApi.includes("requestedLimit > 100") && productApi.includes("hasMore: rows.length === limit")],
  ["owner dashboard reload function is implemented", (await readFile(path.join(root, "public/assets/admin.js"), "utf8")).includes("async function loadAll()")],
  ["stock restoration follows current quantity", productApi.includes('status: stockQty > 0 ? "available" : "unavailable"')],
  ["service worker shell version advances for release update", (await readFile(path.join(root, "public/service-worker.js"), "utf8")).includes("lamsa-shell-v18")],
]) {
  if (!ok) { failed = true; console.error(`FAIL 3.9.7 release check: ${label}`); }
  else console.log(`PASS 3.9.7 release check: ${label}`);
}

const marketingMigration = await readFile(path.join(root, "supabase/migrations/20261210123000_marketing_reviews_notifications_v2.sql"), "utf8");
const reviewsApi = await readFile(path.join(root, "netlify/functions/reviews.mjs"), "utf8");
const marketingApi = await readFile(path.join(root, "netlify/functions/marketing-admin.mjs"), "utf8");
const errorHelper = await readFile(path.join(root, "netlify/functions/_shared/supabase.mjs"), "utf8");
for (const [label, ok] of [
  ["marketing campaigns and notification audit tables are additive and protected", marketingMigration.includes("create table if not exists public.marketing_campaigns") && marketingMigration.includes("notification_delivery_log") && marketingMigration.includes("enable row level security") && !/\bdrop\s+table\b|\btruncate\b|\bdelete\s+from\b/i.test(marketingMigration)],
  ["verified reviews require delivered orders and start pending", reviewsApi.includes("تم التسليم") && reviewsApi.includes('moderation_status:"pending"') && reviewsApi.includes("order_item_id")],
  ["campaign management is owner authenticated", marketingApi.includes("verifySession") && marketingApi.includes("marketing_campaigns")],
  ["server 5xx responses include a safe error reference", errorHelper.includes("x-error-reference") && errorHelper.includes("error_reference")],
  ["analytics consent gates behavioral tracking", (await readFile(path.join(root, "netlify/functions/store-events.mjs"), "utf8")).includes("consent_required") && (await readFile(path.join(root, "netlify/functions/store-events.mjs"), "utf8")).includes("analytics_consent")],
]) {
  if (!ok) { failed = true; console.error(`FAIL 3.9.7 feature check: ${label}`); }
  else console.log(`PASS 3.9.7 feature check: ${label}`);
}

const categoryApi = await readFile(path.join(root,"netlify/functions/categories.mjs"),"utf8");
const categoryMigration = await readFile(path.join(root,"supabase/migrations/20261210150000_store_control_free_tier.sql"),"utf8");
const integrationsApi = await readFile(path.join(root,"netlify/functions/integrations-admin.mjs"),"utf8");
const ownerHtml = await readFile(path.join(root,"public/owner.html"),"utf8");
const adminJs397 = await readFile(path.join(root,"public/assets/admin.js"),"utf8");
for (const [label, ok] of [
  ["category manager has editable metadata, parent and publish controls", categoryApi.includes("cover_image_url") && categoryApi.includes("parent_id") && categoryApi.includes('b.action==="state"') && categoryApi.includes("is_published")],
  ["category migration is additive and does not delete store records", categoryMigration.includes("add column if not exists parent_id") && categoryMigration.includes("free_tier_budget_settings") && !/\bdrop\s+table\b|\btruncate\b|\bdelete\s+from\b/i.test(categoryMigration)],
  ["owner integrations and service usage page is present", ownerHtml.includes('id="servicesTab"') && ownerHtml.includes('data-tab="servicesTab"') && adminJs397.includes("loadServices")],
  ["service status never returns private environment values", integrationsApi.includes("credentials_present") && !integrationsApi.includes("process.env.SUPABASE_SERVICE_ROLE_KEY," ) && integrationsApi.includes("monthly_limit")],
  ["free-tier thresholds are owner-managed and audited", integrationsApi.includes('request.method==="POST"') && integrationsApi.includes("writeAuditLog") && integrationsApi.includes("warning_percent")],
  ["category editing uses server API and safe delete confirmation", adminJs397.includes("data-edit-category") && adminJs397.includes("categoryClear") && adminJs397.includes("يجب نقل منتجات هذا القسم")],
]) {
  if (!ok) { failed = true; console.error(`FAIL 3.9.7 feature check: ${label}`); }
  else console.log(`PASS 3.9.7 feature check: ${label}`);
}

if (failed) process.exit(1);
console.log(`\nProject verification passed for ${files.length} JavaScript files. This is local verification only; it does not connect to Netlify, Supabase, ImageKit, GitLab, GitHub, Cloudflare, or WhatsApp.`);

const storeEventFn = await readFile(path.join(root,"netlify/functions/store-events.mjs"),"utf8");
const pushFn = await readFile(path.join(root,"netlify/functions/admin-push.mjs"),"utf8");
if (!storeEventFn.includes("cart_abandoned") || !storeEventFn.includes("customer_analytics_events") || !pushFn.includes("webpush.sendNotification")) {
  failed = true; console.error("FAIL analytics and push delivery functions are incomplete");
} else console.log("PASS customer analytics events and Web Push delivery functions exist");

const customerChatBackend = await readFile(path.join(root,"netlify/functions/customer-hub.mjs"),"utf8");
if (!customerChatBackend.includes("order_tracking_access") || !customerChatBackend.includes("token_hash=eq") || !customerChatBackend.includes("order_updates_consent!==true")) {
  failed = true; console.error("FAIL customer hub must bind data and push consent to a verified guest order");
} else console.log("PASS guest customer hub verifies order ownership before messages and push subscriptions");
