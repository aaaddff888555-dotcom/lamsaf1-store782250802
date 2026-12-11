const API = {
  auth: "/.netlify/functions/admin-auth",
  products: "/.netlify/functions/products",
  orders: "/.netlify/functions/orders",
  categories: "/.netlify/functions/categories",
  dashboard: "/.netlify/functions/dashboard",
  history: "/.netlify/functions/order-history",
  thankYou: "/.netlify/functions/thank-you",
  imageAuth: "/.netlify/functions/imagekit-auth",
  finance: "/.netlify/functions/admin-finance",
  customers: "/.netlify/functions/admin-customers",
  management: "/.netlify/functions/admin-management",
  promotions: "/.netlify/functions/promotions",
  notifications: "/.netlify/functions/admin-notifications",
  drivers: "/.netlify/functions/delivery-drivers",
  publish: "/.netlify/functions/store-publish",
};
const STATES = ["طلبات جديدة", "قيد مراجعة الطلب", "تم التأكيد", "قيد التوصيل", "تم التسليم", "ملغي"];
const money = n => `${Number(n || 0).toLocaleString("en-US")} ريال يمني`;
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const $ = id => document.getElementById(id);
const state = { token: "", email: "", fullName: "", role: "", permissions: [], products: [], archivedProducts: [], inventoryPurchases: [], orders: [], categories: [], customers: [], expenses: [], deliveryZones: [], report: {}, adminUsers: [], auditLogs: [], currentOrder: null, finance: {}, coupons: [], promotions: [], promotionDraftItems: [], receipts: [], ownerNotifications: [], uploads: { main: "", second: "", banner: "", document: "", mainType: "image/jpeg" }, invoiceCouponPreview: null };

function adenDate(value = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Aden", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(value);
  const part = type => parts.find(x => x.type === type)?.value || "00";
  return `${part("year")}-${part("month")}-${part("day")}`;
}
function toast(message) { const node = $("adminToast"); node.textContent = message; node.classList.add("show"); clearTimeout(toast.timer); toast.timer = setTimeout(() => node.classList.remove("show"), 3000); }
function message(node, text, error = false) { node.textContent = text; node.classList.toggle("error", Boolean(error)); }
function can(permission) { return state.role === "owner" || state.permissions.includes("*") || state.permissions.includes(permission); }
const ROLE_LABELS = { owner: "المالك", manager: "مدير", accountant: "محاسب", sales: "مبيعات", warehouse: "مخزون" };
function applyPermissionsToUI() {
  document.querySelectorAll("[data-permission]").forEach(node => {
    const needed = node.dataset.permission;
    node.classList.toggle("hidden", needed === "owner" ? state.role !== "owner" : !can(needed));
  });
}
async function api(url, options = {}, timeoutMs = 15000) {
  const headers = { ...(options.headers || {}) };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  if (options.body && !headers["content-type"]) headers["content-type"] = "application/json";
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await fetch(url, { ...options, headers, cache: "no-store", signal: controller.signal });
  } catch (cause) {
    if (cause?.name === "AbortError") throw new Error("انتهت مهلة الاتصال بالخدمة. تحقق من الإنترنت ثم أعد المحاولة؛ لم يتم تأكيد العملية.");
    if (!navigator.onLine || cause?.name === "TypeError") throw new Error("تعذر الاتصال بالمتجر. تحقق من اتصال الإنترنت ثم أعد المحاولة.");
    throw new Error("تعذر الوصول إلى خدمة المتجر حالياً. أعد المحاولة بعد قليل.");
  } finally { window.clearTimeout(timeout); }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const fallback = response.status === 401 ? "انتهت جلسة الإدارة أو بيانات الدخول غير صحيحة. سجّل الدخول مجدداً." : response.status === 403 ? "ليس لديك صلاحية لتنفيذ هذا الإجراء." : response.status === 429 ? "تم تجاوز عدد المحاولات. انتظر 15 دقيقة ثم أعد المحاولة." : response.status >= 500 ? "تعذر تنفيذ الطلب بسبب مشكلة في خدمة المتجر أو إعداداتها. حاول لاحقاً أو راجع إعدادات Netlify وSupabase." : `تعذر إكمال العملية (رمز ${response.status}).`;
    const error = new Error(data.error || fallback); error.data = data; error.status = response.status; throw error;
  }
  return data;
}
function showAdmin() {
  $("loginPanel").classList.add("hidden"); $("adminPanel").classList.remove("hidden"); $("logoutButton").classList.remove("hidden");
  $("ownerEmail").textContent = `${state.fullName || state.email} · ${ROLE_LABELS[state.role] || "مستخدم"}`;
  applyPermissionsToUI();
}
function showLogin() {
  $("loginPanel").classList.remove("hidden"); $("adminPanel").classList.add("hidden"); $("logoutButton").classList.add("hidden");
  $("ownerEmail").textContent = ""; state.token = ""; state.email = ""; state.fullName = ""; state.role = ""; state.permissions = [];
}

// Load the owner workspace from the authenticated APIs. All catalog edits are persisted
// immediately; this loader refreshes the dashboard from the source of truth.
async function loadAll() {
  const start = $("reportStart")?.value || "";
  const end = $("reportEnd")?.value || "";
  const financeQuery = start && end ? `?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}` : "";
  const tasks = [
    ["products", () => api(API.products)],
    ["archived", () => api(`${API.products}?archived=true`)],
    ["purchases", async () => api(`${API.products}?purchases=true`).catch(() => ({ purchases: [] }))],
    ["orders", () => api(API.orders)],
    ["categories", () => api(API.categories)],
    ["dashboard", () => api(API.dashboard)],
    ["customers", () => api(API.customers)],
    ["finance", () => api(`${API.finance}${financeQuery}`)],
    ["management", () => api(API.management)],
    ["promotions", () => api(API.promotions)],
  ];
  const results = await Promise.all(tasks.map(async ([key, run]) => [key, await run()]));
  const data = Object.fromEntries(results);
  state.products = data.products.products || [];
  state.archivedProducts = data.archived.products || [];
  state.inventoryPurchases = data.purchases.purchases || [];
  state.orders = data.orders.orders || [];
  state.categories = data.categories.categories || [];
  state.customers = data.customers.customers || [];
  state.finance = data.finance.finance || {};
  state.coupons = data.finance.coupons || [];
  state.receipts = data.finance.receipts || [];
  state.expenses = data.finance.expenses || [];
  state.deliveryZones = data.finance.deliveryZones || [];
  state.report = data.finance.report || {};
  state.auditLogs = data.management.logs || [];
  state.promotions = data.promotions.promotions || [];
  renderProductFormCategories();
  renderProducts(); renderArchivedProducts(); renderInventoryPurchases(); renderOrders();
  renderStats(data.dashboard.stats || {}); renderReports(); renderExpenses();
  renderDeliveryZones(); renderCustomers(); renderUsersAndAudit();
  renderCategories(); renderCoupons(); renderPromotions(); renderReceipts();
  if ($("activeCouponsSummary")) renderActiveCoupons();
  await loadMarketingAndReviews().catch(() => {});
  return data;
}
async function login(event) {
  event.preventDefault();
  const button = $("loginButton"); button.disabled = true; message($("loginMessage"), "جارٍ التحقق من كلمة المرور وتحميل بيانات لوحة الإدارة…");
  try {
    const result = await api(API.auth, { method: "POST", body: JSON.stringify({ pin: $("loginPassword").value }) });
    state.token = result.sessionToken; state.email = "المالك";
    state.fullName = result.fullName || state.email; state.role = result.role || "owner"; state.permissions = result.permissions || (state.role === "owner" ? ["*"] : []);
    await loadAll();
    showAdmin(); $("loginPassword").value = ""; message($("loginMessage"), "تم تسجيل الدخول بنجاح.");
    await loadPublishHistory();
  } catch (error) {
    showLogin();
    const detail = error.status === 503 && /إعداد دخول المالك غير مكتمل/.test(error.message)
      ? `${error.message} تأكد من إضافة LAMSA_ADMIN_PIN وLAMSA_ADMIN_EMAIL وSUPABASE_URL وSUPABASE_SERVICE_ROLE_KEY وLAMSA_SESSION_SECRET في إعدادات Netlify ثم أعد النشر.`
      : error.message;
    message($("loginMessage"), detail, true);
  } finally { button.disabled = false; }
}
async function logout() {
  try { if (state.token) await api(API.auth, { method: "POST", body: JSON.stringify({ action: "logout" }) }); }
  catch { /* Clear the local session even if the network is unavailable. */ }
  showLogin();
}
async function loadOwnerNotifications() { /* تم إيقاف تنبيهات المالك حسب طلبه؛ السجلات التاريخية لا تُحذف. */ }

function renderStats(stats) {
  const o = stats.orders || {}, p = stats.products || {};
  const cards = [
    ["الطلبات الجديدة", o.new], ["قيد المراجعة", o.review], ["تم التأكيد", o.confirmed],
    ["قيد التوصيل", o.delivery], ["تم التسليم", o.delivered], ["إجمالي المنتجات", p.total], ["غير المتوفر", p.unavailable],
    ["زيارات المتجر (30 يومًا)", stats.analytics?.visitors], ["مشاهدات المنتجات", stats.analytics?.productViews],
    ["إضافات إلى السلة", stats.analytics?.addToCart], ["سلات متروكة", stats.analytics?.abandonedCarts],
    ["إكمال الشراء", stats.analytics?.completedCheckouts], ["معدل التحويل", `${Number(stats.analytics?.conversionRate||0)}%`],
  ];
  $("statsGrid").innerHTML = cards.map(([label, value]) => `<div class="stat-card"><span>${esc(label)}</span><strong>${(typeof value === "number" ? value.toLocaleString("en-US") : esc(value ?? "0"))}</strong></div>`).join("");
  const top=stats.analytics?.topViewedProducts||[];
  if($("analyticsTopProducts")) $("analyticsTopProducts").innerHTML=top.length?top.map(row=>{
    const product=state.products.find(item=>item.id===row.productId);
    return `<div class="tracking-item"><strong>${esc(product?.name||row.productId)}</strong><span>${Number(row.views).toLocaleString("en-US")} مشاهدة</span></div>`;
  }).join(""):'<p class="muted">لا توجد مشاهدات مسجلة بعد.</p>';
  const topCart=stats.analytics?.topCartProducts||[];
  if($("analyticsTopCartProducts"))$("analyticsTopCartProducts").innerHTML=topCart.length?topCart.map(row=>{const product=state.products.find(item=>item.id===row.productId);return `<div class="tracking-item"><strong>${esc(product?.name||row.productId)}</strong><span>${Number(row.addedQuantity).toLocaleString("en-US")} إضافة/قطعة</span></div>`;}).join(""):'<p class="muted">لا توجد إضافات مسجلة بعد.</p>';
  const topSales=stats.analytics?.topSellingProducts||[];
  if($("analyticsTopSelling"))$("analyticsTopSelling").innerHTML=topSales.length?topSales.slice(0,10).map(row=>`<div class="tracking-item"><strong>${esc(row.name)} · ${esc(row.color||"بدون لون")}</strong><span>${Number(row.units).toLocaleString("en-US")} قطعة · ${money(row.revenue)}</span></div>`).join(""):'<p class="muted">لا توجد مبيعات مسلّمة ضمن الفترة المتاحة.</p>';
  const terms=stats.analytics?.topSearchTerms||[];
  if($("analyticsTopSearchTerms"))$("analyticsTopSearchTerms").innerHTML=terms.length?terms.map(row=>`<div class="tracking-item"><strong>${esc(row.term)}</strong><span>${Number(row.count).toLocaleString("en-US")} مرة</span></div>`).join(""):'<p class="muted">لا توجد عبارات بحث بموافقة مسجلة.</p>';
  const abandoned=stats.analytics?.recentAbandonedCarts||[];
  if($("analyticsAbandonedCarts")) $("analyticsAbandonedCarts").innerHTML=abandoned.length?abandoned.map(cart=>{
    const lines=(cart.cart||[]).map(item=>`${esc(item.product_name||item.product_id)} × ${Number(item.quantity)} · ${money(item.unit_price)}`).join("<br>");
    return `<div class="tracking-item"><strong>${new Date(cart.createdAt).toLocaleString("ar-YE")}</strong><small>${lines||"سلة بلا تفاصيل"}</small><span>${money(cart.cartValue)}</span></div>`;
  }).join(""):'<p class="muted">لا توجد سلات متروكة مسجلة.</p>';
}
function switchTab(tabId) {
  document.querySelectorAll(".admin-section").forEach(section => section.classList.toggle("hidden", section.id !== tabId));
  document.querySelectorAll(".admin-tabs button").forEach(button => button.classList.toggle("active", button.dataset.tab === tabId));
  if(tabId==="servicesTab") loadServices();
  if(tabId==="driversTab") loadDeliveryDrivers();
}
function renderProductFormCategories() {
  const categories = state.categories.map(c => c.name);
  if (!categories.includes("أخرى")) categories.push("أخرى");
  $("productCategory").innerHTML = `<option value="">بدون قسم</option>` + categories.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join("");
  if($("productCategories")) $("productCategories").innerHTML = categories.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join("");
  if($("inventoryPurchaseProduct")) $("inventoryPurchaseProduct").innerHTML = `<option value="">اختر المنتج</option>` + state.products.map(p => `<option value="${esc(p.id)}">${esc(p.name)} · ${esc(p.color || "بدون لون")} · ${esc(p.num)}</option>`).join("");
}
function renderProducts() {
  const term = ($("adminProductSearch")?.value || "").trim().toLocaleLowerCase("ar");
  const rows = state.products.filter(p => [p.name, p.num, p.color, p.category].join(" ").toLocaleLowerCase("ar").includes(term));
  $("productsCount").textContent = `${state.products.length} منتج`;
  $("adminProductsList").innerHTML = rows.length ? rows.map(p => `
    <article class="admin-product-card"><div class="admin-product-left">${p.mainImage ? `<img src="${esc(p.mainImage)}" alt="">` : ""}<div><strong>${esc(p.name)}</strong><small>رقم ${esc(p.num)} · ${money(p.price)}</small><small>المخزون: ${Number(p.stockQty || 0)} قطعة · ${p.status === "available" ? "متوفر" : "غير متوفر"}</small>${p.purchasePrice == null ? "" : `<small>شراء: ${money(p.purchasePrice)} · ربح الوحدة قبل الخصم: ${money(Number(p.price)-Number(p.purchasePrice))}</small>`}</div></div>
    <div class="admin-product-actions">${can("products.manage") ? `<button class="button button-outline" data-edit-product="${esc(p.id)}">تعديل</button><button class="button button-outline" data-archive-product="${esc(p.id)}">أرشفة</button>` : can("stock.manage") ? `<label>الكمية <input class="field" type="number" min="0" step="1" value="${Number(p.stockQty || 0)}" data-stock-value="${esc(p.id)}" style="width:100px"></label><button class="button button-outline" data-stock-save="${esc(p.id)}">حفظ المخزون</button>` : ""}</div></article>`).join("") : '<div class="empty-state">لا توجد منتجات مسجلة في قاعدة البيانات.</div>';
  $("adminProductsList").querySelectorAll("[data-edit-product]").forEach(b => b.addEventListener("click", () => editProduct(b.dataset.editProduct)));
  $("adminProductsList").querySelectorAll("[data-archive-product]").forEach(b => b.addEventListener("click", () => deleteProduct(b.dataset.archiveProduct)));
  $("adminProductsList").querySelectorAll("[data-stock-save]").forEach(b => b.addEventListener("click", () => updateProductStock(b.dataset.stockSave)));
}
function renderArchivedProducts() {
  const host = $("archivedProductsList"); if (!host) return;
  $("archivedProductsCount").textContent = state.archivedProducts.length;
  host.innerHTML = state.archivedProducts.length ? state.archivedProducts.map(p => `
    <article class="admin-product-card"><div class="admin-product-left">${p.mainImage ? `<img src="${esc(p.mainImage)}" alt="">` : ""}<div><strong>${esc(p.name)}</strong><small>رقم ${esc(p.num)} · ${money(p.price)}</small><small>المخزون المحفوظ: ${Number(p.stockQty || 0)} قطعة · تاريخ الأرشفة: ${p.updatedAt ? new Date(p.updatedAt).toLocaleDateString("ar-YE") : "—"}</small></div></div>
    <div class="admin-product-actions"><button class="button button-outline" data-restore-product="${esc(p.id)}">استعادة</button><button class="button button-outline" data-permanent-delete-product="${esc(p.id)}">حذف نهائي</button></div></article>`).join("") : '<div class="empty-state">أرشيف المنتجات فارغ حاليًا.</div>';
  host.querySelectorAll("[data-restore-product]").forEach(b => b.addEventListener("click", () => restoreProduct(b.dataset.restoreProduct)));
  host.querySelectorAll("[data-permanent-delete-product]").forEach(b => b.addEventListener("click", () => permanentlyDeleteProduct(b.dataset.permanentDeleteProduct)));
}
function showProductList(archived = false) {
  $("adminProductsList").classList.toggle("hidden", archived);
  $("archivedProductsList").classList.toggle("hidden", !archived);
  $("showActiveProducts").classList.toggle("button-primary", !archived);
  $("showActiveProducts").classList.toggle("button-outline", archived);
  $("showArchivedProducts").classList.toggle("button-primary", archived);
  $("showArchivedProducts").classList.toggle("button-outline", !archived);
}
async function restoreProduct(id) {
  if (!confirm("استعادة المنتج إلى قائمة المنتجات الحالية؟")) return;
  try { await api(API.products, { method: "POST", body: JSON.stringify({ action: "restore", id }) }); toast("تمت استعادة المنتج."); await loadAll(); showProductList(false); }
  catch (error) { toast(error.message); }
}
async function permanentlyDeleteProduct(id) {
  if (!confirm("حذف نهائي لا يمكن التراجع عنه. لن يُسمح به إذا كان المنتج مرتبطًا بطلبات أو حركات مخزون. هل تريد المتابعة؟")) return;
  try { await api(`${API.products}?id=${encodeURIComponent(id)}&permanent=true`, { method: "DELETE" }); toast("تم الحذف النهائي للمنتج."); await loadAll(); }
  catch (error) { toast(error.message); }
}
function setImageLink(target, url) {
  const prefix = target === "main" ? "mainImage" : "secondImage";
  const wrap = $(`${prefix}LinkWrap`), field = $(`${prefix}Url`), open = $(`${prefix}Open`);
  field.value = url || "";
  if (url) { open.href = url; wrap.classList.remove("hidden"); }
  else { open.removeAttribute("href"); wrap.classList.add("hidden"); }
}
function setDocumentLink(url) {
  const wrap = $("productDocumentLinkWrap"), field = $("productDocumentUrl"), open = $("productDocumentOpen");
  if (!wrap || !field || !open) return;
  field.value = url || "";
  if (url) { open.href = url; wrap.classList.remove("hidden"); }
  else { open.removeAttribute("href"); wrap.classList.add("hidden"); }
}
function clearProductForm() {
  $("productForm").reset(); $("productId").value = ""; $("productCategory").value = ""; if($("productCategories")) [...$("productCategories").options].forEach(o=>o.selected=false); state.uploads.main = ""; state.uploads.second = ""; state.uploads.document = ""; state.uploads.mainType = "image/jpeg";
  $("mainImagePreview").classList.add("hidden"); $("secondImagePreview").classList.add("hidden");
  setImageLink("main", ""); setImageLink("second", ""); setDocumentLink("");
  $("productFormTitle").textContent = "إضافة منتج"; $("saveProductButton").textContent = "حفظ المنتج";
  $("uploadMessage").textContent = "";
}
function editProduct(id) {
  const p = state.products.find(x => x.id === id); if (!p) return;
  $("productId").value = p.id; $("productNumber").value = p.num; $("productName").value = p.name;
  $("productCategory").value = p.category; if($("productCategories")) [...$("productCategories").options].forEach(o=>o.selected=(p.categories||[p.category]).includes(o.value)); $("productPrice").value = p.price; $("productPurchasePrice").value = p.purchasePrice || 0; $("productLowStock").value = p.lowStockThreshold ?? 5; $("productColor").value = p.color || "";
  $("productOrigin").value = p.originCountry || ""; $("productStock").value = p.stockQty || 0;
  $("productStatus").value = p.status || "available"; $("productDescription").value = p.desc || "";
  state.uploads.main = p.mainImage || ""; state.uploads.second = p.zoomImage || ""; state.uploads.document = p.documentUrl || ""; state.uploads.mainType = p.mainImageType || "image/jpeg";
  if (state.uploads.main) { $("mainImagePreview").src = state.uploads.main; $("mainImagePreview").classList.remove("hidden"); }
  else $("mainImagePreview").classList.add("hidden");
  if (state.uploads.second) { $("secondImagePreview").src = state.uploads.second; $("secondImagePreview").classList.remove("hidden"); }
  else $("secondImagePreview").classList.add("hidden");
  setImageLink("main", state.uploads.main); setImageLink("second", state.uploads.second); setDocumentLink(state.uploads.document);
  $("productFormTitle").textContent = `تعديل المنتج ${p.num}`; $("saveProductButton").textContent = "حفظ التعديلات";
  switchTab("productsTab"); $("productForm").scrollIntoView({ behavior: "smooth", block: "start" });
}
async function updateProductStock(id, directValue = undefined) {
  const field = document.querySelector(`[data-stock-value="${CSS.escape(id)}"]`);
  const stockQty = Number(directValue !== undefined ? directValue : field?.value);
  if (!Number.isInteger(stockQty) || stockQty < 0) { toast("أدخل كمية مخزون صحيحة."); return; }
  try {
    await api(API.products, { method: "POST", body: JSON.stringify({ action: "stock_update", id, stock_qty: stockQty }) });
    await loadAll(); toast("تم تحديث المخزون وتسجيل حركة الكمية.");
  } catch (error) { toast(error.message); }
}
async function uploadImage(file, target) {
  if (!file) return "";
  const isDocument = target === "document";
  const allowedType = isDocument ? file.type === "application/pdf" : /^(image\/jpeg|image\/png|image\/webp)$/.test(file.type);
  const maxSize = isDocument ? 15 * 1024 * 1024 : 10 * 1024 * 1024;
  if (!allowedType || file.size <= 0 || file.size > maxSize) throw new Error(isDocument ? "اختر ملف PDF لا يتجاوز 15MB." : "اختر JPG أو PNG أو WebP بحجم لا يتجاوز 10MB.");
  message($("uploadMessage"), "جارٍ تجهيز الرفع الآمن…");
  const auth = await api(API.imageAuth, { method: "POST", body: JSON.stringify({ mimeType: file.type, fileSize: file.size, target }) });
  const form = new FormData();
  form.append("file", file); form.append("fileName", file.name); form.append("publicKey", auth.publicKey);
  form.append("token", auth.token); form.append("expire", String(auth.expire)); form.append("signature", auth.signature);
  const productId = $("productId").value || (target === "main" || target === "second" || target === "document" ? crypto.randomUUID() : "");
  if (productId && !$("productId").value) $("productId").value = productId;
  const folder = target === "banner"
    ? "/lamsa-yemen/banners"
    : isDocument
      ? `/lamsa-yemen/documents/${productId || "store"}`
      : `/lamsa-yemen/products/${productId}`;
  form.append("folder", folder); form.append("useUniqueFileName", "true");
  const progress = $("uploadProgress");
  if (progress) { progress.value = 0; progress.classList.remove("hidden"); }
  message($("uploadMessage"), isDocument ? "جارٍ رفع ملف PDF إلى ImageKit…" : "جارٍ رفع الصورة مباشرة إلى ImageKit…");
  const data = await new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "https://upload.imagekit.io/api/v1/files/upload");
    xhr.upload.addEventListener("progress", event => {
      if (event.lengthComputable) {
        const percent = Math.round((event.loaded / event.total) * 100);
        if (progress) progress.value = percent;
        message($("uploadMessage"), `جارٍ الرفع إلى ImageKit… ${percent}%`);
      }
    });
    xhr.addEventListener("load", () => {
      const result = (() => { try { return JSON.parse(xhr.responseText || "{}"); } catch { return {}; } })();
      if (xhr.status >= 200 && xhr.status < 300 && result.url) resolve(result);
      else reject(new Error(result.message || "تعذر رفع الملف إلى ImageKit."));
    });
    xhr.addEventListener("error", () => reject(new Error("انقطع الاتصال أثناء رفع الملف. تحقق من الإنترنت ثم أعد المحاولة.")));
    xhr.addEventListener("abort", () => reject(new Error("تم إلغاء رفع الملف.")));
    xhr.send(form);
  });
  let uploadedUrl;
  try { uploadedUrl = new URL(data.url); } catch { throw new Error("أعاد مزود الملفات رابطًا غير صالح."); }
  let endpoint;
  try { endpoint = new URL(auth.urlEndpoint); } catch { throw new Error("عنوان ImageKit غير صحيح في إعدادات الموقع."); }
  if (uploadedUrl.protocol !== "https:" || uploadedUrl.host !== endpoint.host) throw new Error("الرابط ليس رابط HTTPS تابعًا لمساحة ImageKit المعتمدة.");
  if (progress) progress.value = 100;
  message($("uploadMessage"), isDocument ? "تم رفع ملف PDF إلى ImageKit. احفظ المنتج لتثبيت الرابط." : "تم رفع الصورة إلى ImageKit. احفظ المنتج لتثبيت الرابط.");
  return uploadedUrl.href;
}
async function chooseImage(event, target) {
  const file = event.target.files?.[0]; if (!file) return;
  if (!/^(image\/jpeg|image\/png|image\/webp)$/.test(file.type)) {
    message($("uploadMessage"), "ارفع صورة JPG أو PNG أو WebP. ملفات PDF لها خانة منفصلة ولا تُستخدم كصورة للمنتج.", true);
    event.target.value = ""; return;
  }
  const preview = target === "main" ? $("mainImagePreview") : $("secondImagePreview");
  try {
    const url = await uploadImage(file, target);
    state.uploads[target] = url;
    if (target === "main") state.uploads.mainType = file.type;
    preview.src = url; preview.classList.remove("hidden");
    setImageLink(target, url);
  } catch (error) { message($("uploadMessage"), error.message, true); event.target.value = ""; }
}
async function chooseProductDocument(event) {
  const file = event.target.files?.[0]; if (!file) return;
  try {
    state.uploads.document = await uploadImage(file, "document");
    setDocumentLink(state.uploads.document);
    message($("uploadMessage"), "تم رفع ملف PDF إلى ImageKit. احفظ المنتج لتثبيت الرابط.");
  } catch (error) { message($("uploadMessage"), error.message, true); event.target.value = ""; }
}
async function saveProduct(event) {
  event.preventDefault();
  const button = $("saveProductButton"); button.disabled = true;
  try {
    const product = {
      id: $("productId").value || undefined, num: $("productNumber").value.trim(), name: $("productName").value.trim(),
      category: $("productCategory").value, categoryIds: $("productCategories")?[...$("productCategories").selectedOptions].map(o=>o.value):[], price: $("productPrice").value, purchasePrice: $("productPurchasePrice").value, lowStockThreshold: $("productLowStock").value, color: $("productColor").value.trim(),
      originCountry: $("productOrigin").value.trim(), stockQty: $("productStock").value,
      status: $("productStatus").value, desc: $("productDescription").value.trim(),
      mainImage: state.uploads.main, mainImageType: state.uploads.mainType || "image/jpeg", zoomImage: state.uploads.second, documentUrl: state.uploads.document,
    };
    if (!product.name) throw new Error("اسم المنتج مطلوب.");
    if (!product.mainImage || !product.zoomImage || product.mainImage === product.zoomImage || product.mainImageType === "application/pdf") throw new Error("يلزم رفع صورتين فعليتين لهذا اللون: صورة رئيسية وصورة إضافية. ارفع ملفات PDF في خانة الملف المنفصل.");
    const result = await api(API.products, { method: "POST", body: JSON.stringify({ action: "upsert", product }) });
    toast("تم حفظ المنتج والمخزون في قاعدة البيانات."); clearProductForm(); await loadAll();
  } catch (error) { toast(error.message); }
  finally { button.disabled = false; }
}
async function deleteProduct(id) {
  if (!confirm("أرشفة هذا المنتج؟ سيختفي من واجهة المتجر، ويمكن استعادته لاحقًا، وستبقى سجلات الطلبات والمخزون محفوظة.")) return;
  try { await api(`${API.products}?id=${encodeURIComponent(id)}`, { method: "DELETE" }); toast("تمت أرشفة المنتج."); await loadAll(); }
  catch (error) { toast(error.message); }
}

function availableInvoiceProducts() { return state.products.filter(p => p.status === "available" && Number(p.stockQty || 0) > 0); }
function addInvoiceItemRow(productId = "") {
  const host = $("invoiceItemsContainer");
  const products = availableInvoiceProducts();
  if (!products.length) { host.innerHTML = '<div class="empty-state">لا توجد منتجات متاحة بمخزون كافٍ لإضافتها إلى الفاتورة.</div>'; renderInvoiceCalculation(); return; }
  if (host.querySelector(".empty-state")) host.innerHTML = "";
  const row = document.createElement("div"); row.className = "invoice-item-row";
  row.innerHTML = `<label>المنتج<select class="field" data-invoice-product><option value="">اختر المنتج</option>${products.map(p => `<option value="${esc(p.id)}" ${p.id === productId ? "selected" : ""}>${esc(p.name)} · ${esc(p.num)} · ${money(p.price)}</option>`).join("")}</select></label><label>الكمية<input class="field" data-invoice-quantity type="number" min="1" step="1" value="1"></label><div class="invoice-item-price"><small>سعر الوحدة</small><strong data-invoice-price>—</strong><small>الإجمالي: <b data-invoice-line-total>—</b></small></div><button class="button button-outline" type="button" data-remove-invoice-item aria-label="حذف المنتج من الفاتورة">إزالة</button>`;
  host.append(row);
  row.querySelector("[data-invoice-product]").addEventListener("change", () => { state.invoiceCouponPreview = null; updateInvoiceItemRow(row); renderInvoiceCalculation(); });
  row.querySelector("[data-invoice-quantity]").addEventListener("input", () => { state.invoiceCouponPreview = null; updateInvoiceItemRow(row); renderInvoiceCalculation(); });
  row.querySelector("[data-remove-invoice-item]").addEventListener("click", () => { row.remove(); if (!host.querySelector(".invoice-item-row")) addInvoiceItemRow(); state.invoiceCouponPreview = null; renderInvoiceCalculation(); });
  updateInvoiceItemRow(row); renderInvoiceCalculation();
}
function updateInvoiceItemRow(row) {
  const product = state.products.find(p => p.id === row.querySelector("[data-invoice-product]").value);
  const qty = Number(row.querySelector("[data-invoice-quantity]").value || 0);
  row.querySelector("[data-invoice-price]").textContent = product ? money(product.price) : "—";
  row.querySelector("[data-invoice-line-total]").textContent = product && Number.isInteger(qty) && qty > 0 ? money(Number(product.price) * qty) : "—";
  const quantityInput = row.querySelector("[data-invoice-quantity]");
  if (product) { quantityInput.max = String(product.stockQty); quantityInput.title = `المتوفر ${product.stockQty} قطعة`; }
  else { quantityInput.removeAttribute("max"); quantityInput.removeAttribute("title"); }
}
function getInvoiceLines() {
  const rows = [...$("invoiceItemsContainer").querySelectorAll(".invoice-item-row")];
  const lines = rows.map(row => ({ product: state.products.find(p => p.id === row.querySelector("[data-invoice-product]").value), quantity: Number(row.querySelector("[data-invoice-quantity]").value) }));
  return lines.filter(line => line.product);
}
function invoiceSubtotal() { return getInvoiceLines().reduce((sum, line) => sum + Number(line.product.price) * line.quantity, 0); }
function deliveryFeeFor(governorate, district = "") {
  const zones = state.deliveryZones || [];
  const exact = zones.find(z => z.active !== false && z.governorate === governorate && z.district === district);
  const base = zones.find(z => z.active !== false && z.governorate === governorate && !z.district);
  return Number(exact?.fee ?? base?.fee ?? (governorate === "أمانة العاصمة" ? 750 : 1500));
}
function invoiceDeliveryFee() { const governorate = $("invoiceGovernorate")?.value; const district = $("invoiceDistrict")?.value.trim() || ""; return governorate ? deliveryFeeFor(governorate, district) : 0; }
function renderInvoiceCalculation() {
  const host = $("invoiceCalculation"); if (!host) return;
  const subtotal = invoiceSubtotal();
  const code = $("manualInvoiceCoupon")?.value.trim().toUpperCase() || "";
  const discount = state.invoiceCouponPreview?.valid && state.invoiceCouponPreview.code === code ? Number(state.invoiceCouponPreview.discount_amount || 0) : 0;
  const delivery = invoiceDeliveryFee();
  host.innerHTML = `<div><span>إجمالي المنتجات</span><strong>${money(subtotal)}</strong></div><div><span>الخصم ${code ? `(${esc(code)})` : ""}</span><strong>− ${money(discount)}</strong></div><div><span>رسوم التوصيل</span><strong>${money(delivery)}</strong></div><div class="invoice-total"><span>الإجمالي النهائي</span><strong>${money(Math.max(0, subtotal - discount + delivery))}</strong></div>`;
}
function renderActiveCoupons() {
  const now = Date.now();
  const active = state.coupons.filter(c => c.active && (!c.starts_at || new Date(c.starts_at).getTime() <= now) && (!c.expires_at || new Date(c.expires_at).getTime() >= now) && (c.max_uses == null || Number(c.used_count || 0) < Number(c.max_uses)));
  const datalist = $("activeCouponCodes");
  if (datalist) datalist.innerHTML = active.map(c => `<option value="${esc(c.code)}">${esc(c.discount_type === "percentage" ? `${c.discount_value}%` : money(c.discount_value))}</option>`).join("");
  const host = $("activeCouponsSummary"); if (!host) return;
  host.innerHTML = active.length ? `<strong>الخصومات المستمرة والفعالة حاليًا</strong><div>${active.map(c => `<span class="coupon-chip"><b>${esc(c.code)}</b> · ${c.discount_type === "percentage" ? `${Number(c.discount_value)}%` : money(c.discount_value)}${Number(c.min_order_amount || 0) ? ` · حد أدنى ${money(c.min_order_amount)}` : ""}</span>`).join("")}</div>` : '<span class="muted">لا توجد خصومات فعالة حاليًا.</span>';
}
async function validateInvoiceCoupon(showToast = false) {
  const code = $("manualInvoiceCoupon").value.trim().toUpperCase();
  const subtotal = invoiceSubtotal();
  const output = $("invoiceCouponMessage");
  state.invoiceCouponPreview = null;
  if (!code) { message(output, "لم يتم اختيار خصم."); renderInvoiceCalculation(); return false; }
  if (!(subtotal > 0)) { message(output, "أضف المنتجات أولًا حتى يمكن التحقق من الخصم.", true); renderInvoiceCalculation(); return false; }
  try {
    const result = await api(`${API.finance}?action=validate_coupon&code=${encodeURIComponent(code)}&subtotal=${encodeURIComponent(subtotal)}`);
    state.invoiceCouponPreview = result;
    message(output, `خصم معتمد: ${money(result.discount_amount)} · بعد الخصم ${money(result.total_after_discount)}.`);
    renderInvoiceCalculation();
    if (showToast) toast("الخصم صحيح ومعتمد في أدوات الخصومات.");
    return true;
  } catch (error) {
    message(output, error.message, true); renderInvoiceCalculation();
    if (showToast) toast(error.message);
    return false;
  }
}
function clearInvoiceForm() {
  $("manualInvoiceForm").reset();
  $("invoiceItemsContainer").innerHTML = "";
  state.invoiceCouponPreview = null;
  $("invoiceCouponMessage").textContent = "";
  $("manualInvoiceMessage").textContent = "";
  $("manualInvoiceDate").textContent = new Date().toLocaleDateString("ar-YE");
  addInvoiceItemRow(); renderInvoiceCalculation();
}
async function createManualInvoice(event) {
  event.preventDefault();
  const button = $("createInvoiceButton"); button.disabled = true;
  try {
    const customer = {
      full_name: $("invoiceCustomerName").value.trim(), phone: $("invoiceCustomerPhone").value.trim(),
      governorate: $("invoiceGovernorate").value, district: $("invoiceDistrict").value.trim(), detailed_address: $("invoiceAddress").value.trim(),
    };
    const selected = getInvoiceLines();
    if (!selected.length) throw new Error("أضف منتجًا واحدًا على الأقل.");
    const aggregate = new Map();
    for (const line of selected) {
      if (!Number.isInteger(line.quantity) || line.quantity < 1 || line.quantity > Number(line.product.stockQty || 0)) throw new Error(`تحقق من كمية المنتج ${line.product.name}. المتوفر ${line.product.stockQty} قطعة.`);
      aggregate.set(line.product.id, (aggregate.get(line.product.id) || 0) + line.quantity);
    }
    for (const [id, qty] of aggregate) {
      const product = state.products.find(p => p.id === id);
      if (qty > Number(product.stockQty || 0)) throw new Error(`إجمالي كمية ${product.name} يتجاوز المخزون المتوفر.`);
    }
    const couponCode = $("manualInvoiceCoupon").value.trim().toUpperCase();
    if (couponCode && !(state.invoiceCouponPreview?.valid && state.invoiceCouponPreview.code === couponCode)) {
      const valid = await validateInvoiceCoupon();
      if (!valid) throw new Error("تحقق من كود الخصم قبل حفظ الفاتورة.");
    }
    const result = await api(API.orders, { method: "POST", body: JSON.stringify({
      action: "admin_create", customer,
      items: [...aggregate].map(([product_id, quantity]) => ({ product_id, quantity })), coupon_code: couponCode,
    }) });
    toast(`تم إنشاء الفاتورة رقم ${result.order.orderNumber}.`);
    state.currentOrder = null;
    await loadAll();
    switchTab("ordersTab");
    const saved = state.orders.find(order => order.id === result.order.id);
    if (saved) { await showOrder(saved.id); toast(`الفاتورة رقم ${saved.order_number} جاهزة للطباعة من تفاصيل الطلب.`); }
    clearInvoiceForm();
  } catch (error) { message($("manualInvoiceMessage"), error.message, true); }
  finally { button.disabled = false; }
}

function statusClass(status) { return status === "تم التسليم" ? "delivered" : ""; }
function filteredOrders() {
  const query = $("orderSearch").value.trim().toLocaleLowerCase("ar");
  const status = $("statusFilter").value;
  const rows = state.orders.filter(o => {
    const customer = o.customers || {};
    const q = [o.order_number, customer.full_name, customer.phone].join(" ").toLocaleLowerCase("ar");
    return (!status || o.status === status) && (!query || q.includes(query));
  });
  if ($("orderSort").value === "oldest") rows.reverse();
  return rows;
}
function renderOrders() {
  const rows = filteredOrders();
  renderSalesInvoices(); $("orderCount").textContent = `${rows.length} طلب`;
  $("ordersList").innerHTML = rows.length ? rows.map(o => {
    const c = o.customers || {};
    return `<article class="order-card" data-order-id="${esc(o.id)}"><div class="order-card-main"><strong>طلب رقم ${esc(o.order_number)}</strong><small>${esc(c.full_name || "") } · ${esc(c.phone || "")}</small><small>${esc(c.governorate || "")} · ${new Date(o.created_at).toLocaleString("ar-YE")}</small><button type="button" class="button button-outline order-invoice-action" data-order-invoice="${esc(o.id)}">إنشاء / طباعة الفاتورة</button></div><div><span class="status-badge ${statusClass(o.status)}">${esc(o.status)}</span><small style="display:block;text-align:left;margin-top:6px">${money(o.total)}</small></div></article>`;
  }).join("") : '<div class="empty-state">لا توجد طلبات تطابق البحث.</div>';
  $("ordersList").querySelectorAll("[data-order-id]").forEach(card => card.addEventListener("click", () => showOrder(card.dataset.orderId)));
  $("ordersList").querySelectorAll("[data-order-invoice]").forEach(button => button.addEventListener("click", event => { event.stopPropagation(); const order = state.orders.find(o => o.id === button.dataset.orderInvoice); if (order) printOrderDocument(order, "invoice"); }));
}

function renderSalesInvoices() {
  const host = $("salesInvoicesList"); if (!host) return;
  const rows = [...state.orders].sort((a,b)=>new Date(b.created_at)-new Date(a.created_at));
  host.innerHTML = rows.length ? rows.map(o => { const c=o.customers||{}; const invoice=Array.isArray(o.sales_invoices)?o.sales_invoices[0]:o.sales_invoices; return `<article class="order-card"><div class="order-card-main"><strong>فاتورة رقم ${esc(invoice?.invoice_number ? `INV-${invoice.invoice_number}` : `INV-${o.order_number}`)}</strong><small>الطلب #${esc(o.order_number)} · ${esc(c.full_name||"عميل")}</small><small>${new Date(o.created_at).toLocaleString("ar-YE")} · ${money(o.total)}</small></div><button class="button button-outline" type="button" data-invoice-print="${esc(o.id)}">طباعة / حفظ PDF</button></article>`; }).join("") : '<div class="empty-state">لا توجد فواتير.</div>';
  host.querySelectorAll("[data-invoice-print]").forEach(b=>b.addEventListener("click",()=>{const o=state.orders.find(x=>x.id===b.dataset.invoicePrint);if(o)printOrderDocument(o,"invoice");}));
}

function printOrderDocument(order, kind, receipt = null) {
  const customer = order.customers || {};
  const items = order.order_items || [];
  const isReceipt = kind === "receipt";
  const title = isReceipt ? "سند قبض / PAYMENT RECEIPT" : "فاتورة مبيعات / SALES INVOICE";
  const invoiceRow = Array.isArray(order.sales_invoices) ? order.sales_invoices[0] : order.sales_invoices;
  const docNo = isReceipt ? `RC-${receipt?.receipt_number || String(receipt?.id || order.order_number).slice(-8)}` : `INV-${invoiceRow?.invoice_number || order.order_number}`;
  const rows = items.map((item, index) => { const original = Number(item.original_unit_price || item.unit_price); const current = Number(item.unit_price || 0); const saving = Math.max(0, original - current); return `<tr><td>${index + 1}</td><td>${esc(item.item_number || "—")}</td><td>${esc(item.color || "—")}</td><td>${Number(item.quantity || 0)}</td><td>${money(original)}</td><td>${money(current)}</td><td>${money(saving * Number(item.quantity || 0))}</td><td>${money(item.line_total ?? current * Number(item.quantity || 0))}</td></tr>`; }).join("");
  const uniqueProducts = new Set(items.map(item => String(item.item_number || item.product_id || "")).filter(Boolean)).size;
  const uniqueProductColorLines = new Set(items.map(item => `${item.item_number || item.product_id || ""}::${item.color || ""}`)).size;
  const orderReceipts = (Array.isArray(order.payment_receipts) ? order.payment_receipts : state.receipts.filter(r => r.order_id === order.id)).slice().sort((a,b) => new Date(a.received_at) - new Date(b.received_at));
  const paidAsOf = isReceipt && receipt ? orderReceipts.filter(r => new Date(r.received_at) <= new Date(receipt.received_at)).reduce((sum, r) => sum + Number(r.amount || 0), 0) : orderReceipts.reduce((sum, r) => sum + Number(r.amount || 0), 0);
  const currentReceiptAmount = isReceipt ? Number(receipt?.amount || 0) : 0;
  const remaining = Math.max(0, Number(order.total || 0) - paidAsOf);
  const popup = window.open("", "_blank", "width=900,height=900");
  if (!popup) { toast("يرجى السماح بفتح النوافذ المنبثقة لطباعة المستند."); return; }
  popup.document.open();
  popup.document.write(`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} ${esc(order.order_number)}</title><style>
  *{box-sizing:border-box}body{font-family:Tahoma,Arial,sans-serif;color:#191713;margin:0;padding:25px;background:#f4f1e9}.paper{max-width:850px;margin:auto;background:#fff;border:1px solid #d4c29b;padding:30px}.head{display:flex;justify-content:space-between;align-items:center;gap:20px;border-bottom:3px solid #b58a3b;padding-bottom:17px}.brand{display:flex;align-items:center;gap:12px}.brand-logo{width:62px;height:62px;object-fit:contain;flex:0 0 auto}.brand h1{margin:0 0 5px;font-size:22px;color:#79551c}.brand h2{margin:0;font-size:14px;direction:ltr;text-align:right;color:#51452e}.brand p{margin:7px 0 0;color:#666;font-size:12px}.doc-title{text-align:left}.doc-title h2{margin:0;color:#79551c;font-size:20px}.doc-title small{display:block;color:#555;margin-top:7px}.meta,.customer{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:17px 0}.meta div,.customer div{padding:10px;background:#faf8f3;border:1px solid #eee3ca;border-radius:6px}.label{color:#777;font-size:10px;display:block;margin-bottom:5px}.value{font-weight:bold;font-size:12px;overflow-wrap:anywhere}.customer{grid-template-columns:repeat(2,1fr)}.customer h3{grid-column:1/-1;margin:0;color:#79551c;font-size:14px}table{width:100%;border-collapse:collapse;margin:18px 0;font-size:12px}th{background:#17130c;color:#f2d48d}th,td{border:1px solid #ddd;padding:10px;text-align:right}tbody tr:nth-child(even){background:#faf9f6}.totals{width:min(390px,100%);margin-right:auto;border:1px solid #e3d4b2;padding:12px;border-radius:7px}.totals div{display:flex;justify-content:space-between;gap:10px;padding:6px;font-size:12px}.grand{border-top:2px solid #c59b4b;margin-top:6px;padding-top:11px!important;font-size:17px!important;font-weight:bold;color:#79551c}.notice{margin-top:20px;padding:14px;border:1px dashed #c59b4b;text-align:center;background:#fffcf5;font-size:12px;line-height:1.9}.sign{display:flex;justify-content:space-between;gap:25px;margin-top:48px;color:#555;font-size:11px}.foot{text-align:center;margin-top:28px;padding-top:12px;border-top:1px solid #ddd;color:#777;font-size:10px}.ltr{direction:ltr;unicode-bidi:embed}@media(max-width:650px){body{padding:0}.paper{padding:12px}.head{align-items:flex-start}.brand h1{font-size:17px}.brand h2{font-size:11px}.meta{grid-template-columns:1fr 1fr}.customer{grid-template-columns:1fr}.paper table{font-size:10px}th,td{padding:6px}}@media print{body{padding:0;background:#fff}.paper{border:0;max-width:none;padding:10mm}@page{size:A4;margin:8mm}}
  </style></head><body><main class="paper"><header class="head"><div class="brand"><img class="brand-logo" src="${location.origin}/assets/branding/lamsa-logo-optimized.webp" alt="شعار متجر لمسة"><div><h1>متجر لمسة للأقمشة الرجالية</h1><h2>LAMSA MEN'S FABRICS STORE</h2><p class="ltr">779702131 · 782250802</p><p>صنعاء · اليمن</p></div></div><div class="doc-title"><h2>${title}</h2><small>${esc(docNo)}</small></div></header>
  <section class="meta"><div><span class="label">رقم الطلب</span><span class="value">${esc(order.order_number)}</span></div><div><span class="label">تاريخ المستند</span><span class="value">${new Date().toLocaleDateString("ar-YE")}</span></div><div><span class="label">تاريخ الطلب</span><span class="value">${new Date(order.created_at).toLocaleDateString("ar-YE")}</span></div></section>
  <section class="customer"><h3>بيانات العميل</h3><div><span class="label">اسم العميل</span><span class="value">${esc(customer.full_name || "—")}</span></div><div><span class="label">المحافظة</span><span class="value">${esc(customer.governorate || "—")}</span></div><div><span class="label">المديرية</span><span class="value">${esc(customer.district || "—")}</span></div><div><span class="label">رقم الهاتف</span><span class="value">${esc(customer.phone || "—")}</span></div><div><span class="label">ملاحظة الطلب</span><span class="value">${esc(order.customer_note || "—")}</span></div></section>
  <table><thead><tr><th>#</th><th>رقم المنتج</th><th>اللون</th><th>الكمية</th><th>السعر الأصلي</th><th>السعر المعتمد</th><th>التوفير</th><th>إجمالي السطر</th></tr></thead><tbody>${rows}</tbody></table>
  <section class="totals"><div><span>عدد القطع</span><strong>${Number(order.item_count || 0)}</strong></div><div><span>عدد المنتجات المختلفة</span><strong>${uniqueProducts}</strong></div><div><span>عدد أسطر المنتجات والألوان</span><strong>${uniqueProductColorLines}</strong></div><div><span>إجمالي المنتجات</span><strong>${money(order.subtotal)}</strong></div>${Number(order.promotion_discount_amount || 0) > 0 ? `<div><span>خصومات العروض</span><strong>− ${money(order.promotion_discount_amount)}</strong></div>` : ""}${Number(order.coupon_discount_amount || 0) > 0 ? `<div><span>خصم الكوبون ${order.coupon_code_used ? `(${esc(order.coupon_code_used)})` : ""}</span><strong>− ${money(order.coupon_discount_amount)}</strong></div>` : ""}${Math.max(0,Number(order.discount_amount || 0)-Number(order.promotion_discount_amount || 0)-Number(order.coupon_discount_amount || 0)) > 0 ? `<div><span>خصم إضافي</span><strong>− ${money(Number(order.discount_amount)-Number(order.promotion_discount_amount || 0)-Number(order.coupon_discount_amount || 0))}</strong></div>` : Number(order.discount_amount || 0) > 0 && !Number(order.promotion_discount_amount || 0) && !Number(order.coupon_discount_amount || 0) ? `<div><span>الخصم</span><strong>− ${money(order.discount_amount)}</strong></div>` : ""}<div><span>الإجمالي بعد الخصم</span><strong>${money(Math.max(0,Number(order.subtotal || 0)-Number(order.discount_amount || 0)))}</strong></div><div><span>رسوم التوصيل</span><strong>${money(order.delivery_fee)}</strong></div>${isReceipt ? `<div><span>المبلغ المستلم في هذا السند</span><strong>${money(currentReceiptAmount)}</strong></div><div class="grand"><span>الرصيد المتبقي</span><strong>${money(remaining)}</strong></div>` : `<div class="grand"><span>الإجمالي النهائي</span><strong>${money(order.total)}</strong></div>`}</section>
  ${isReceipt ? `<div class="notice">تم استلام مبلغ ${money(currentReceiptAmount)} من العميل.<br>طريقة الدفع: ${esc(receipt?.payment_method || "نقدًا")}<br>تاريخ الاستلام: ${receipt?.received_at ? new Date(receipt.received_at).toLocaleString("ar-YE") : new Date().toLocaleString("ar-YE")}</div>` : `<div class="notice">فاتورة صادرة من متجر لمسة للأقمشة الرجالية.</div>`}
  <div class="sign"><span>توقيع العميل: __________________</span><span>توقيع المتجر: __________________</span></div><footer class="foot">شكرًا لثقتكم بمتجر لمسة · LAMSA MEN'S FABRICS</footer></main></body></html>`);
  popup.document.close(); setTimeout(() => { try { popup.focus(); popup.print(); } catch { /* document remains available */ } }, 700);
}

function printManualReceipt() {
  const data = { name: $("manualReceiptName").value.trim(), governorate: $("manualReceiptGovernorate").value.trim(), district: $("manualReceiptDistrict").value.trim(), order: $("manualReceiptOrder").value.trim(), amount: Number($("manualReceiptAmount").value), receiver: $("manualReceiptReceiver").value.trim() };
  if (!data.name || !data.governorate || !data.district || !data.order || !Number.isFinite(data.amount) || data.amount <= 0) { toast("أكمل بيانات سند القبض والمبلغ بصورة صحيحة."); return; }
  const popup = window.open("", "_blank", "width=850,height=850"); if (!popup) { toast("اسمح بفتح النوافذ المنبثقة لطباعة السند."); return; }
  popup.document.write(`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>سند قبض لمسة</title><style>*{box-sizing:border-box}body{font-family:Tahoma,Arial;margin:0;padding:25px;background:#f4f1e9;color:#191713}.paper{max-width:760px;margin:auto;background:white;border:1px solid #c9a45d;padding:32px}.head{border-bottom:3px solid #b58a3b;padding-bottom:18px;display:flex;justify-content:space-between;gap:15px}.head-brand{display:flex;align-items:center;gap:12px}.head-brand img{width:58px;height:58px;object-fit:contain}.head h1{margin:0;color:#79551c;font-size:22px}.head h2{margin:5px 0;direction:ltr;font-size:14px}.head p{margin:6px 0;font-size:12px}.title{text-align:left;color:#79551c;font-size:22px}.grid{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:25px 0}.field{padding:15px;border:1px solid #e8dfcc;background:#faf8f3;border-radius:7px}.field small{display:block;color:#777;margin-bottom:7px}.field strong{font-size:15px}.amount{text-align:center;border:2px solid #c9a45d;padding:20px;margin:25px 0;font-size:24px;color:#79551c}.sign{margin-top:65px;display:flex;justify-content:flex-start}.foot{text-align:center;border-top:1px solid #ddd;margin-top:35px;padding-top:15px;color:#777;font-size:11px}@media print{body{padding:0;background:white}.paper{border:0}@page{size:A4;margin:10mm}}</style></head><body><main class="paper"><header class="head"><div class="head-brand"><img src="${location.origin}/assets/branding/lamsa-logo-optimized.webp" alt="شعار متجر لمسة"><div><h1>متجر لمسة للأقمشة الرجالية</h1><h2>LAMSA MEN'S FABRICS STORE</h2><p>779702131 · 782250802</p><p>صنعاء · اليمن</p></div></div><strong class="title">سند قبض</strong></header><section class="grid"><div class="field"><small>اسم العميل</small><strong>${esc(data.name)}</strong></div><div class="field"><small>رقم الطلب</small><strong>${esc(data.order)}</strong></div><div class="field"><small>المحافظة</small><strong>${esc(data.governorate)}</strong></div><div class="field"><small>المديرية</small><strong>${esc(data.district)}</strong></div></section><div class="amount">المبلغ المستلم: ${money(data.amount)}</div><div>تاريخ الإصدار: ${new Date().toLocaleDateString("ar-YE")}</div><div class="sign">اسم المستلم: ${esc(data.receiver || "________________________")}</div><footer class="foot">شكرًا لثقتكم بمتجر لمسة للأقمشة الرجالية</footer></main></body></html>`);
  popup.document.close(); setTimeout(() => { try { popup.focus(); popup.print(); } catch { /* keep printable document open */ } }, 500);
}

async function showOrder(id) {
  const order = state.orders.find(o => o.id === id); if (!order) return;
  state.currentOrder = order;
  const c = order.customers || {}, items = order.order_items || [];
  const orderPaid = paidForOrder(order.id);
  const orderRemaining = remainingForOrder(order.id);
  const unallocatedDiscount = Math.max(0, Number(order.discount_amount || 0) - Number(order.promotion_discount_amount || 0));
  const orderProfit = can("finance.view") ? items.reduce((sum, item) => sum + Number(item.line_total || 0) - Number(item.purchase_price || 0) * Number(item.quantity || 0), 0) - unallocatedDiscount : null;
  const shortages = can("products.view") ? items.map(item => {
    const product = state.products.find(p => p.id === item.product_id);
    const available = Number(product?.stockQty || 0);
    return (!product || product.status !== "available" || available < Number(item.quantity))
      ? { name: item.product_name, requested: Number(item.quantity), available, missing: !product }
      : null;
  }).filter(Boolean) : [];
  const stockAlert = shortages.length
    ? `<div class="stock-alert" role="alert"><strong>تنبيه مخزون: لا يمكن تسجيل التسليم حاليًا</strong><ul>${shortages.map(x => `<li>${esc(x.name)}: المطلوب ${x.requested} قطعة، والمتوفر ${x.missing ? "المنتج غير موجود" : `${x.available} قطعة`}</li>`).join("")}</ul><span>حدّث كمية المخزون أو حالة المنتج أولًا. سيمنع الخادم التسليم أيضًا حتى لو تغيرت البيانات بعد فتح هذه الصفحة.</span></div>`
    : "";
  const statuses = STATES.map(s => `<option ${s === order.status ? "selected" : ""} ${s === "تم التسليم" && shortages.length ? "disabled" : ""}>${esc(s)}</option>`).join("");
  const detail = $("orderDetail"); detail.classList.remove("hidden");
  detail.innerHTML = `
    <div class="detail-top"><h3>تفاصيل الطلب رقم ${esc(order.order_number)}</h3><span class="status-badge ${statusClass(order.status)}">${esc(order.status)}</span></div>
    <div class="detail-grid"><div class="detail-box"><h4>بيانات العميل</h4><p>الاسم: ${esc(c.full_name)}</p><p>الهاتف: ${esc(c.phone)}</p><p>المحافظة: ${esc(c.governorate)}</p><p>المديرية: ${esc(c.district)}</p><p>العنوان: ${esc(c.detailed_address)}</p></div>
    <div class="detail-box"><h4>ملخص المبلغ</h4><p>عدد القطع: ${Number(order.item_count || 0)}</p><p>إجمالي المنتجات: ${money(order.subtotal)}</p><p>الخصم: ${money(order.discount_amount || 0)}</p><p>التوصيل: ${money(order.delivery_fee)}</p><p><strong>الإجمالي: ${money(order.total)}</strong></p><p>المبالغ المستلمة: ${money(orderPaid)}</p><p><strong>المتبقي على العميل: ${money(orderRemaining)}</strong></p>${orderProfit === null ? "" : `<p><strong>${order.status === "تم التسليم" ? "الربح المحقق" : "الربح المتوقع"} بعد الخصم وقبل المصاريف: ${money(orderProfit)}</strong></p>`}<p>وقت الطلب: ${new Date(order.created_at).toLocaleString("ar-YE")}</p><p>حالة المخزون: ${order.stock_deducted_at ? "تم الخصم عند التسليم" : order.stock_reserved_at ? "محجوز بعد تأكيد الإدارة" : order.status === "ملغي" ? "تم إلغاء الحجز إن وجد" : "غير محجوز؛ ينتظر تأكيد الإدارة"}</p></div></div>
    <h4>المنتجات المطلوبة</h4><div class="order-lines">${items.map(i => `<div class="order-line">${i.image_url ? `<img src="${esc(i.image_url)}" alt="">` : "<span></span>"}<div><strong>${esc(i.product_name)}</strong><small>رقم المنتج: ${esc(i.item_number)} · اللون: ${esc(i.color || "غير محدد")}</small><small>الكمية: ${Number(i.quantity)}</small>${i.image_url ? `<a href="${esc(i.image_url)}" target="_blank" rel="noopener noreferrer" class="muted">فتح الصورة الرئيسية</a>` : ""}</div><strong>${money(i.line_total)}</strong></div>`).join("")}</div>
    ${stockAlert}
    <div class="order-tools">${can("orders.manage") ? `<label>تغيير الحالة<select id="nextOrderStatus" class="field">${statuses}</select></label><label id="deliveryDriverWrap" class="hidden">المندوب المسؤول<select id="deliveryDriverSelect" class="field"><option value="">اختر المندوب</option></select></label><button class="button button-outline" id="addDeliveryDriver" type="button">إضافة مندوب (الاسم والرقم)</button><button class="button button-primary" id="saveOrderStatus" type="button">حفظ الحالة</button>` : ""}${(can("discounts.manage") || can("orders.discount")) && order.status !== "تم التسليم" ? `<label>خصم الطلب<input class="field" id="orderDiscount" type="number" min="0" max="${Number(order.subtotal)}" step="1" value="${Number(order.discount_amount || 0)}"></label><button class="button button-outline" id="saveOrderDiscount" type="button">حفظ الخصم</button>` : ""}<button class="button button-outline" id="printInvoice" type="button">طباعة الفاتورة</button>${can("receipts.manage") ? `<button class="button button-outline" id="prepareReceipt" type="button">تسجيل سند قبض جديد</button>` : ""}<button class="button button-outline" id="closeOrderDetail" type="button">إغلاق التفاصيل</button></div>
    <h4 style="margin-top:18px">سجل تغييرات الحالة</h4><div id="orderHistory" class="history-list">جارٍ تحميل السجل…</div>`;
  $("saveOrderStatus")?.addEventListener("click", () => updateOrderStatus(order.id));
  const driverWrap=$("deliveryDriverWrap"), driverSelect=$("deliveryDriverSelect"), statusSelect=$("nextOrderStatus");
  const syncDriverVisibility=()=>driverWrap?.classList.toggle("hidden",statusSelect?.value!=="قيد التوصيل");
  statusSelect?.addEventListener("change",syncDriverVisibility); syncDriverVisibility();
  if(driverSelect){
    try {
      const result=await api(API.drivers);
      driverSelect.innerHTML='<option value="">اختر المندوب</option>'+result.drivers.filter(d=>d.active).map(d=>`<option value="${esc(d.id)}" ${d.id===order.delivery_driver_id?"selected":""}>${esc(d.full_name)} — ${esc(d.phone)}</option>`).join("");
    } catch(e) { toast("تعذر تحميل قائمة المندوبين: "+e.message); }
  }
  $("addDeliveryDriver")?.addEventListener("click",async()=>{
    const full_name=prompt("اسم المندوب:"); if(!full_name?.trim())return;
    const phone=prompt("رقم هاتف المندوب:"); if(!phone?.trim())return;
    try { const result=await api(API.drivers,{method:"POST",body:JSON.stringify({full_name,phone})});
      const opt=document.createElement("option");opt.value=result.driver.id;opt.textContent=`${result.driver.full_name} — ${result.driver.phone}`;driverSelect.append(opt);driverSelect.value=result.driver.id;toast("تمت إضافة المندوب.");
    } catch(e){toast(e.message);}
  });
  $("saveOrderDiscount")?.addEventListener("click", () => saveOrderDiscount(order.id));
  $("printInvoice").addEventListener("click", () => printOrderDocument(order, "invoice"));
  $("prepareReceipt")?.addEventListener("click", () => prepareReceiptForOrder(order.id));
  $("closeOrderDetail").addEventListener("click", () => detail.classList.add("hidden"));
  try {
    const history = await api(`${API.history}?order_id=${encodeURIComponent(order.id)}`);
    $("orderHistory").innerHTML = history.history.length ? history.history.map(h => `<div class="history-row"><strong>${esc(h.previous_status || "إنشاء الطلب")} ← ${esc(h.new_status)}</strong><br>${new Date(h.changed_at).toLocaleString("ar-YE")} · ${esc(h.actor_email)}<br>${esc(h.details || "")}</div>`).join("") : "لا يوجد سجل بعد.";
  } catch (error) { $("orderHistory").textContent = error.message; }
}
function paidForOrder(orderId) {
  const order = state.orders.find(o => o.id === orderId);
  const receipts = Array.isArray(order?.payment_receipts) ? order.payment_receipts : state.receipts.filter(r => r.order_id === orderId);
  return receipts.reduce((sum, receipt) => sum + Number(receipt.amount || 0), 0);
}
function remainingForOrder(orderId) { const order = state.orders.find(o => o.id === orderId); return Math.max(0, Number(order?.total || 0) - paidForOrder(orderId)); }
function updateReceiptBalance() {
  const orderId = $("receiptOrder")?.value;
  const order = state.orders.find(o => o.id === orderId);
  if (!order) { $("receiptBalanceMessage").textContent = "اختر الطلب لعرض المبلغ المتبقي."; $("receiptAmount").removeAttribute("max"); return; }
  const paid = paidForOrder(orderId), remaining = remainingForOrder(orderId);
  $("receiptBalanceMessage").textContent = `إجمالي الطلب ${money(order.total)} · المستلم ${money(paid)} · المتبقي ${money(remaining)}.`;
  $("receiptAmount").max = String(remaining);
  if (!$("receiptAmount").value || Number($("receiptAmount").value) > remaining) $("receiptAmount").value = remaining > 0 ? String(remaining) : "";
  $("receiptAmount").disabled = remaining <= 0;
  $("receiptForm").querySelector('button[type="submit"]').disabled = remaining <= 0;
}
function prepareReceiptForOrder(orderId) {
  switchTab("receiptsTab");
  $("receiptOrder").value = orderId;
  updateReceiptBalance();
  $("receiptAmount").focus();
}
async function saveOrderDiscount(id) { try { await api(API.finance,{method:"POST",body:JSON.stringify({action:"order_discount",order_id:id,discount_amount:Number($("orderDiscount").value)})}); toast("تم حفظ الخصم وتحديث إجمالي الطلب."); await loadAll(); } catch(e) { toast(e.message); } }
async function loadDeliveryDrivers() {
  const host=$("deliveryDriversList"); if(!host)return;
  try {
    const data=await api(API.drivers);
    const drivers=data.drivers||[];
    host.innerHTML=drivers.length?drivers.map(d=>`<article class="order-card"><div class="order-card-main"><strong>${esc(d.full_name)}</strong><small>${esc(d.phone)}</small><small>الحالة: ${d.active?"نشط":"موقوف"}</small></div><div class="order-card-actions"><button class="button button-outline" data-edit-driver="${esc(d.id)}">تعديل</button><button class="button button-outline" data-toggle-driver="${esc(d.id)}" data-active="${d.active?"true":"false"}">${d.active?"إيقاف":"تفعيل"}</button></div></article>`).join(""):'<div class="empty-state">لا يوجد مناديب مسجلون بعد.</div>';
    host.querySelectorAll("[data-edit-driver]").forEach(btn=>btn.addEventListener("click",async()=>{
      const d=drivers.find(x=>x.id===btn.dataset.editDriver); if(!d)return;
      const full_name=prompt("اسم المندوب:",d.full_name); if(full_name===null)return;
      const phone=prompt("رقم هاتف المندوب:",d.phone); if(phone===null)return;
      try{await api(API.drivers,{method:"PATCH",body:JSON.stringify({id:d.id,full_name,phone})});toast("تم تحديث بيانات المندوب.");await loadDeliveryDrivers();}catch(e){toast(e.message);}
    }));
    host.querySelectorAll("[data-toggle-driver]").forEach(btn=>btn.addEventListener("click",async()=>{
      try{await api(API.drivers,{method:"PATCH",body:JSON.stringify({id:btn.dataset.toggleDriver,active:btn.dataset.active!=="true"})});toast("تم تحديث حالة المندوب.");await loadDeliveryDrivers();}catch(e){toast(e.message);}
    }));
  }catch(e){host.innerHTML=`<div class="empty-state">${esc(e.message)}</div>`;}
}
async function addDeliveryDriverFromList(){
  const full_name=prompt("اسم المندوب:"); if(!full_name?.trim())return;
  const phone=prompt("رقم هاتف المندوب:"); if(!phone?.trim())return;
  try{await api(API.drivers,{method:"POST",body:JSON.stringify({full_name,phone})});toast("تمت إضافة المندوب.");await loadDeliveryDrivers();}catch(e){toast(e.message);}
}
$("addDriverFromList")?.addEventListener("click",addDeliveryDriverFromList);

async function updateOrderStatus(id) {
  const status = $("nextOrderStatus").value;
  if (status === "تم التأكيد" && !confirm("سيحجز النظام الكميات من المخزون الآن بعد تأكيد الإدارة. هل تؤكد الطلب؟")) return;
  if (status === "ملغي" && !confirm("سيُلغي النظام الطلب ويحرر الكمية المحجوزة إن وجدت، مع الاحتفاظ بسجل الطلب. هل تريد المتابعة؟")) return;
  if (status === "تم التسليم" && !confirm("سيخصم النظام الكميات من المخزون الآن داخل معاملة واحدة. هل تم تسليم الطلب فعليًا؟")) return;
  try {
    const delivery_driver_id = status === "قيد التوصيل" ? $("deliveryDriverSelect")?.value : undefined;
    if(status === "قيد التوصيل" && !delivery_driver_id){toast("اختر المندوب ورقمه قبل حفظ حالة قيد التوصيل.");return;}
    const result = await api(API.orders, { method: "PATCH", body: JSON.stringify({ order_id: id, status, delivery_driver_id }) });
    const labels = {
      "تم التأكيد":"تم تأكيد الطلب وحجز الكمية وتجهيز فاتورة PDF الخاصة بالعميل.",
      "قيد التوصيل":"تم تحديث الطلب إلى قيد التوصيل وتثبيت المندوب المختار.",
      "تم التسليم":"تم تسجيل تسليم الطلب وتحديث المخزون."
    };
    toast(labels[status] || "تم تحديث حالة الطلب وحفظ سجل العملية.");
    await loadAll();
    if (result.manualMessage) {
      const m = result.manualMessage;
      const title = status === "تم التأكيد" ? "فاتورة PDF ورسالة تأكيد الطلب" :
        status === "قيد التوصيل" ? "رسالة بيانات المندوب" : "رسالة شكر بعد التسليم";
      const invoiceLine = m.invoiceUrl ? "\\n\\nرابط الفاتورة PDF: " + m.invoiceUrl : "";
      const approval = `تم تنفيذ الأمر: ${labels[status] || status}\\n\\nسيتم تجهيز رسالة إلى العميل: ${m.customerName} (${m.phone})\\n\\n${title}\\n\\nنص الرسالة:\\n${m.message}\\n\\nهل توافق على فتح محادثة واتساب مع العميل؟ لن تُرسل الرسالة تلقائياً.`;
      if (confirm(approval)) {
        window.location.href = m.whatsappUrl;
      }
    }
  } catch (error) {
    toast(error.message);
    if (error.message.includes("المخزون الحالي لا يكفي")) await loadAll();
  }
}

function renderInventoryPurchases() {
  const host = $("inventoryPurchasesList");
  if (!host) return;
  host.innerHTML = state.inventoryPurchases.length ? state.inventoryPurchases.map(p => `<div class="low-stock-row"><div><strong>${esc(p.products?.name || "منتج")}${p.products?.color ? ` · ${esc(p.products.color)}` : ""}</strong><small>${esc(p.products?.item_number || p.product_id)} · ${Number(p.quantity).toLocaleString("en-US")} قطعة × ${money(p.unit_cost)} = ${money(p.total_cost)}</small><small>${esc(p.supplier || "بدون مورد")} · ${new Date(p.received_at).toLocaleString("ar-YE")}${p.reference_number ? ` · مرجع ${esc(p.reference_number)}` : ""}</small>${p.note ? `<small>${esc(p.note)}</small>` : ""}</div></div>`).join("") : '<div class="empty-state">لا توجد توريدات مسجلة بعد.</div>';
}
async function receiveInventoryPurchase(event) {
  event.preventDefault();
  const button = $("inventoryPurchaseSave");
  button.disabled = true;
  try {
    const productId = $("inventoryPurchaseProduct").value;
    const quantity = Number($("inventoryPurchaseQuantity").value);
    const unitCost = Number($("inventoryPurchaseCost").value);
    if (!productId || !Number.isInteger(quantity) || quantity < 1 || !Number.isFinite(unitCost) || unitCost < 0) throw new Error("اختر المنتج وأدخل كمية وتكلفة صحيحتين.");
    const result = await api(API.products, { method: "POST", body: JSON.stringify({ action: "purchase_receive", product_id: productId, quantity, unit_cost: unitCost, supplier: $("inventoryPurchaseSupplier").value, reference_number: $("inventoryPurchaseReference").value, note: $("inventoryPurchaseNote").value, update_purchase_price: $("inventoryPurchaseUpdateCost").checked }) });
    $("inventoryPurchaseForm").reset();
    await loadAll();
    toast(`تم تسجيل التوريد وزيادة المخزون إلى ${Number(result.stock_qty).toLocaleString("en-US")} قطعة.`);
  } catch (error) { toast(error.message); }
  finally { button.disabled = false; }
}

function renderReports() {
  const delivered = state.orders.filter(o => o.status === "تم التسليم");
  const deliveredRevenue = delivered.reduce((sum, o) => sum + Number(o.total || 0), 0);
  const totalSalesValue = state.orders.reduce((sum, o) => sum + Number(o.total || 0), 0);
  const pending = state.orders.filter(o => o.status !== "تم التسليم");
  const pendingValue = pending.reduce((sum, o) => sum + Number(o.total || 0), 0);
  const paidTotal = state.receipts.reduce((sum, r) => sum + Number(r.amount || 0), 0);
  const outstandingTotal = state.orders.reduce((sum, o) => sum + remainingForOrder(o.id), 0);
  const stockUnits = state.products.reduce((sum, p) => sum + Number(p.stockQty || 0), 0);
  const stockCost = state.products.reduce((sum, p) => sum + Number(p.stockQty || 0) * Number(p.purchasePrice || 0), 0);
  const stockRetail = state.products.reduce((sum, p) => sum + Number(p.stockQty || 0) * Number(p.price || 0), 0);
  const low = state.products.filter(p => p.status === "available" && Number(p.stockQty || 0) <= Number(p.lowStockThreshold ?? 5));
  const metrics = [
    ["إجمالي الطلبات / الفواتير", state.orders.length],
    ["طلبات قيد المتابعة", pending.length],
    ["الفواتير المسلّمة", delivered.length],
    ["قيمة المبيعات المسجّلة", money(totalSalesValue)],
    ["قيمة الطلبات المسلّمة", money(deliveredRevenue)],
    ["قيمة الطلبات قيد المتابعة", money(pendingValue)],
  ];
  $("reportSummary").innerHTML = metrics.map(([label, value]) => `<article class="report-metric"><small>${esc(label)}</small><strong>${esc(value)}</strong></article>`).join("");
  const f = state.finance || {};
  const financeMetrics = [
    ["تكلفة البضاعة المباعة", money(f.delivered_cost)],
    ["خصومات الطلبات المسلّمة", money(f.delivered_discounts)],
    ["الربح الإجمالي بعد الخصم وقبل المصاريف", money(f.gross_profit)],
    ["إجمالي سندات القبض", money(f.receipt_total ?? paidTotal)],
    ["المبالغ المتبقية على العملاء", money(f.outstanding_total ?? outstandingTotal)],
    ["وحدات المخزون الحالية", stockUnits.toLocaleString("en-US")],
    ["تكلفة المخزون الحالي", money(stockCost)],
    ["قيمة المخزون بسعر البيع", money(stockRetail)],
  ];
  $("financeSummary").innerHTML = financeMetrics.map(([label,value]) => `<article class="report-metric"><small>${esc(label)}</small><strong>${esc(value)}</strong></article>`).join("");
  const r = state.report || {};
  const periodMetrics = [["إيراد المنتجات المسلّمة", money(r.revenue)], ["تكلفة البضاعة المباعة", money(r.cost)], ["الربح الإجمالي", money(r.gross_profit)], ["المصروفات", money(r.expenses)], ["صافي الربح", money(r.net_profit)], ["المبالغ المحصّلة خلال الفترة", money(r.collected)], ["الأرصدة المتبقية لطلبات الفترة", money(r.outstanding)]];
  $("periodReportSummary").innerHTML = periodMetrics.map(([label,value]) => `<article class="report-metric"><small>${esc(label)}</small><strong>${esc(value)}</strong></article>`).join("");
  const renderPeriodRows = (rows, target) => { const host = $(target); if (!host) return; host.innerHTML = Array.isArray(rows) && rows.length ? rows.map(x => `<div class="low-stock-row"><div><strong>${esc(x.period)}</strong><small>الإيراد ${money(x.revenue)} · التكلفة ${money(x.cost)} · المصروفات ${money(x.expenses)} · التحصيل ${money(x.collected)}</small></div><span>صافي ${money(x.net_profit)}</span></div>`).join("") : '<div class="empty-state">لا توجد حركة مالية في هذه الفترة.</div>'; };
  renderPeriodRows(r.daily, "dailyReportList"); renderPeriodRows(r.monthly, "monthlyReportList"); renderPeriodRows(r.yearly, "yearlyReportList");
  $("lowStockList").innerHTML = low.length ? low.map(p => `<div class="low-stock-row"><div><strong>${esc(p.name)}</strong><small>رقم ${esc(p.num)} · ${esc(p.category || "بدون قسم")}</small></div><span>${Number(p.stockQty || 0)} قطعة</span>${can("products.manage") ? `<button class="button button-outline" data-stock-edit="${esc(p.id)}">تعديل المنتج</button>` : can("stock.manage") ? `<button class="button button-outline" data-stock-edit="${esc(p.id)}">تعديل المخزون</button>` : ""}</div>`).join("") : '<div class="empty-state">لا توجد منتجات متاحة بمخزون منخفض حاليًا.</div>';
  $("lowStockList").querySelectorAll("[data-stock-edit]").forEach(btn => btn.addEventListener("click", () => {
    if (can("products.manage")) editProduct(btn.dataset.stockEdit);
    else { const current = state.products.find(p => p.id === btn.dataset.stockEdit); const next = prompt(`الكمية الجديدة للمنتج ${current?.name || ""}:`, String(current?.stockQty ?? 0)); if (next !== null) { const field = document.querySelector(`[data-stock-value="${CSS.escape(btn.dataset.stockEdit)}"]`); updateProductStock(btn.dataset.stockEdit, next); } }
  }));
}

function exportOrdersCsv() {
  const headers = ["رقم الطلب","التاريخ","الحالة","اسم العميل","الهاتف","المحافظة","المديرية","العنوان","عدد القطع","قيمة المنتجات","التوصيل","الإجمالي"];
  const rows = state.orders.map(o => { const c=o.customers||{}; return [o.order_number,o.created_at,o.status,c.full_name,c.phone,c.governorate,c.district,c.detailed_address,o.item_count,o.subtotal,o.delivery_fee,o.total]; });
  const quote = v => `"${String(v ?? "").replace(/"/g,'""')}"`;
  const csv = "\ufeff" + [headers,...rows].map(row => row.map(quote).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], {type:"text/csv;charset=utf-8"}));
  const a = document.createElement("a"); a.href=url; a.download=`lamsa-orders-${adenDate()}.csv`; a.click(); URL.revokeObjectURL(url);
  toast("تم تجهيز ملف الطلبات للتنزيل.");
}


async function deleteReceipt(id) {
  if (!confirm("سيتم حذف سند القبض من رصيد الطلب مع الاحتفاظ بنسخة القيم في سجل المراجعة. هل تريد المتابعة؟")) return;
  try { await api(API.finance, { method: "POST", body: JSON.stringify({ action: "receipt_delete", receipt_id: id }) }); await loadAll(); toast("تم حذف السند مع تسجيل العملية في سجل المراجعة."); }
  catch (error) { toast(error.message); }
}

function renderExpenses() {
  const host = $("expensesList"); if (!host) return;
  host.innerHTML = state.expenses.length ? state.expenses.map(e => `<div class="low-stock-row"><div><strong>${esc(e.category)} · ${money(e.amount)}</strong><small>${esc(e.expense_date)} · ${esc(e.description || "بدون بيان")}</small><small>أُدخل بواسطة ${esc(e.created_by || "—")}</small></div>${can("expenses.manage") ? `<div class="admin-product-actions"><button class="button button-outline" data-expense-edit="${esc(e.id)}">تعديل</button><button class="button button-outline" data-expense-delete="${esc(e.id)}">حذف</button></div>` : ""}</div>`).join("") : '<div class="empty-state">لا توجد مصروفات مسجلة.</div>';
  host.querySelectorAll("[data-expense-edit]").forEach(b => b.addEventListener("click", () => editExpense(b.dataset.expenseEdit)));
  host.querySelectorAll("[data-expense-delete]").forEach(b => b.addEventListener("click", () => deleteExpense(b.dataset.expenseDelete)));
}
function clearExpenseForm() { $("expenseForm")?.reset(); $("expenseId").value = ""; $("expenseDate").value = adenDate(); }
function editExpense(id) { const e = state.expenses.find(x => x.id === id); if (!e) return; $("expenseId").value=e.id; $("expenseDate").value=e.expense_date; $("expenseCategory").value=e.category; $("expenseAmount").value=e.amount; $("expenseDescription").value=e.description || ""; }
async function saveExpense(event) { event.preventDefault(); try { await api(API.finance,{method:"POST",body:JSON.stringify({action:"expense_save",expense:{id:$("expenseId").value || undefined,expense_date:$("expenseDate").value,category:$("expenseCategory").value,amount:Number($("expenseAmount").value),description:$("expenseDescription").value}})}); clearExpenseForm(); await loadAll(); toast("تم حفظ المصروف وتحديث صافي الأرباح."); } catch(e) { toast(e.message); } }
async function deleteExpense(id) { if (!confirm("حذف هذا المصروف؟ سيُسجل الحذف في سجل الإدارة.")) return; try { await api(API.finance,{method:"POST",body:JSON.stringify({action:"expense_delete",id})}); await loadAll(); toast("تم حذف المصروف."); } catch(e) { toast(e.message); } }

function renderDeliveryZones() {
  const host = $("deliveryZonesList"); if (!host) return;
  host.innerHTML = state.deliveryZones.length ? state.deliveryZones.map(z => `<div class="low-stock-row"><div><strong>${esc(z.governorate)}${z.district ? ` · ${esc(z.district)}` : " · تعرفة المحافظة الافتراضية"}</strong><small>${money(z.fee)} · ${z.active ? "فعالة" : "متوقفة"}</small></div>${can("delivery.manage") ? `<div class="admin-product-actions"><button class="button button-outline" data-zone-edit="${esc(z.id)}">تعديل</button>${z.district ? `<button class="button button-outline" data-zone-delete="${esc(z.id)}">حذف</button>` : ""}</div>` : ""}</div>`).join("") : '<div class="empty-state">لم تُحمّل تعريفات التوصيل بعد.</div>';
  if (can("delivery.manage")) {
    host.querySelectorAll("[data-zone-edit]").forEach(b => b.addEventListener("click", () => editDeliveryZone(b.dataset.zoneEdit)));
    host.querySelectorAll("[data-zone-delete]").forEach(b => b.addEventListener("click", () => deleteDeliveryZone(b.dataset.zoneDelete)));
  }
}
function clearDeliveryZoneForm() { $("deliveryZoneForm")?.reset(); $("deliveryZoneId").value=""; $("deliveryZoneActive").checked=true; }
function editDeliveryZone(id) { const z=state.deliveryZones.find(x=>x.id===id); if(!z)return; $("deliveryZoneId").value=z.id; $("deliveryGovernorate").value=z.governorate; $("deliveryDistrict").value=z.district || ""; $("deliveryFee").value=z.fee; $("deliveryZoneActive").checked=z.active; }
async function saveDeliveryZone(event) { event.preventDefault(); try { await api(API.finance,{method:"POST",body:JSON.stringify({action:"delivery_zone_save",zone:{id:$("deliveryZoneId").value || undefined,governorate:$("deliveryGovernorate").value,district:$("deliveryDistrict").value.trim(),fee:Number($("deliveryFee").value),active:$("deliveryZoneActive").checked}})}); clearDeliveryZoneForm(); await loadAll(); toast("تم حفظ رسوم التوصيل. سيُطبق سعر المديرية على الطلبات الجديدة."); } catch(e) { toast(e.message); } }
async function deleteDeliveryZone(id) { if(!confirm("حذف تعرفة هذه المديرية؟ سيعود النظام إلى تعرفة المحافظة الافتراضية."))return; try { await api(API.finance,{method:"POST",body:JSON.stringify({action:"delivery_zone_delete",id})}); await loadAll(); toast("تم حذف تعرفة المديرية."); } catch(e) { toast(e.message); } }

function renderCustomers() {
  const host=$("customersList"); if(!host)return;
  const term=($("customerSearch")?.value||"").trim().toLocaleLowerCase("ar");
  const rows=state.customers.filter(c=>[c.full_name,c.phone,c.alternate_phone,c.governorate,c.district].join(" ").toLocaleLowerCase("ar").includes(term));
  $("customersCount").textContent=`${state.customers.length} ملف عميل`;
  host.innerHTML=rows.length?rows.map(c=>{const orders=c.orders||[];const total=orders.reduce((a,o)=>a+Number(o.total||0),0);const paid=orders.reduce((a,o)=>a+(o.payment_receipts||[]).reduce((x,r)=>x+Number(r.amount||0),0),0);return `<div class="low-stock-row"><div><strong>${esc(c.full_name)}</strong><small>${esc(c.phone)} · ${esc(c.governorate)} / ${esc(c.district)}</small><small>${orders.length} فاتورة · إجمالي ${money(total)} · محصّل ${money(paid)} · متبقٍ ${money(Math.max(0,total-paid))}</small></div><div class="admin-product-actions"><button class="button button-outline" data-customer-view="${esc(c.id)}">كشف الحساب</button>${can("customers.manage") ? `<button class="button button-outline" data-customer-edit="${esc(c.id)}">تعديل الملف</button>` : ""}</div></div>`}).join(""):'<div class="empty-state">لا توجد ملفات عملاء مطابقة.</div>';
  host.querySelectorAll("[data-customer-view]").forEach(b=>b.addEventListener("click",()=>viewCustomer(b.dataset.customerView)));
  host.querySelectorAll("[data-customer-edit]").forEach(b=>b.addEventListener("click",()=>editCustomer(b.dataset.customerEdit)));
}
function viewCustomer(id) { const c=state.customers.find(x=>x.id===id); if(!c)return; const orders=(c.orders||[]).slice().sort((a,b)=>new Date(b.created_at)-new Date(a.created_at)); const host=$("customerDetail"); host.classList.remove("hidden"); host.innerHTML=`<div class="section-heading"><h3>كشف حساب: ${esc(c.full_name)}</h3><button class="button button-outline" id="closeCustomerDetail">إغلاق</button></div><p>الهاتف: ${esc(c.phone)}</p><p>العنوان: ${esc(c.governorate)} / ${esc(c.district)} · ${esc(c.detailed_address)}</p><div class="low-stock-list">${orders.length?orders.map(o=>{const paid=(o.payment_receipts||[]).reduce((a,r)=>a+Number(r.amount||0),0);return `<div class="low-stock-row"><div><strong>فاتورة #${esc(o.order_number)} · ${esc(o.status)}</strong><small>${new Date(o.created_at).toLocaleDateString("ar-YE")} · الإجمالي ${money(o.total)} · مدفوع ${money(paid)}</small></div><span>متبقي ${money(Math.max(0,Number(o.total||0)-paid))}</span></div>`}).join(""):'<div class="empty-state">لا توجد فواتير مرتبطة بهذا الملف.</div>'}</div>`; $("closeCustomerDetail").addEventListener("click",()=>host.classList.add("hidden")); }
function editCustomer(id) { const c=state.customers.find(x=>x.id===id); if(!c)return; $("customerId").value=c.id; $("customerFullName").value=c.full_name; $("customerPhone").value=c.phone; $("customerAlternatePhone").value=c.alternate_phone||""; $("customerGovernorate").value=c.governorate; $("customerDistrict").value=c.district; $("customerAddress").value=c.detailed_address; $("customerNotes").value=c.notes||""; $("customerForm").classList.remove("hidden"); $("customerForm").scrollIntoView({behavior:"smooth",block:"center"}); }
function clearCustomerForm() { $("customerForm")?.reset(); $("customerId").value=""; $("customerForm")?.classList.add("hidden"); }
async function saveCustomer(event) { event.preventDefault(); try { await api(API.customers,{method:"PATCH",body:JSON.stringify({id:$("customerId").value,customer:{full_name:$("customerFullName").value,phone:$("customerPhone").value,alternate_phone:$("customerAlternatePhone").value,governorate:$("customerGovernorate").value,district:$("customerDistrict").value,detailed_address:$("customerAddress").value,notes:$("customerNotes").value}})}); clearCustomerForm(); await loadAll(); toast("تم تحديث ملف العميل."); } catch(e) { toast(e.message); } }

function renderUsersAndAudit() {
  const logsHost=$("adminAuditList"); if(!logsHost)return;
  logsHost.innerHTML=state.auditLogs.length?state.auditLogs.map(log=>`<div class="low-stock-row"><div><strong>${esc(log.action)} · ${esc(log.entity_type)} ${esc(log.entity_id)}</strong><small>${new Date(log.created_at).toLocaleString("ar-YE")} · ${esc(log.actor_email)}</small><small>${esc(JSON.stringify(log.details||{}).slice(0,360))}</small></div></div>`).join(""):'<div class="empty-state">لا توجد عمليات مسجلة في سجل الإدارة بعد.</div>';
}
function renderCategories() {
  const host=$("categoriesList");if(!host)return;
  const parent=$("categoryParent");if(parent){const current=parent.value;parent.innerHTML='<option value="">قسم رئيسي</option>'+state.categories.map(c=>`<option value="${esc(c.id)}">${esc(c.name)}</option>`).join("");if([...parent.options].some(o=>o.value===current))parent.value=current;}
  host.innerHTML=state.categories.map(c=>`<div class="category-card"><div><strong>${esc(c.name)}</strong><small>${esc(c.slug||"")} · ${c.is_published===false?"مسودة":"منشور"} · ${c.is_active===false?"متوقف":"نشط"} · ${Number(c.products_per_page||24)} منتج/صفحة</small><small>${esc(c.description||"")}</small></div><div class="category-card-actions"><button class="button button-outline" data-edit-category="${esc(c.id)}">تعديل</button><button class="button button-outline" data-category-state="${c.is_published===false?"publish":"draft"}" data-category-id="${esc(c.id)}">${c.is_published===false?"نشر":"مسودة"}</button><button class="button button-outline" data-category-state="${c.is_active===false?"active":"inactive"}" data-category-id="${esc(c.id)}">${c.is_active===false?"تفعيل":"إيقاف"}</button><button class="button button-outline" data-delete-category="${esc(c.name)}">حذف</button></div></div>`).join("");
  host.querySelectorAll("[data-edit-category]").forEach(b=>b.addEventListener("click",()=>editCategory(b.dataset.editCategory)));
  host.querySelectorAll("[data-category-state]").forEach(b=>b.addEventListener("click",async()=>{try{await api(API.categories,{method:"POST",body:JSON.stringify({action:"state",id:b.dataset.categoryId,state:b.dataset.categoryState})});await loadAll();toast("تم تحديث حالة القسم.");}catch(e){toast(e.message);}}));
  host.querySelectorAll("[data-delete-category]").forEach(b=>b.addEventListener("click",()=>deleteCategory(b.dataset.deleteCategory)));
}
function clearCategoryForm(){const f=$("categoryForm");if(!f)return;f.reset();$("categoryEditId").value="";$("categorySort").value="99";$("categoryPageSize").value="24";$("categoryActive").checked=true;$("categoryPublished").checked=true;$("categoryDisplay").value="grid";}
function editCategory(id){const c=state.categories.find(x=>x.id===id);if(!c)return;$("categoryEditId").value=c.id;$("newCategoryName").value=c.name;$("categorySlug").value=c.slug||"";$("categoryParent").value=c.parent_id||"";$("categorySort").value=c.sort_order??99;$("categoryPageSize").value=c.products_per_page||24;$("categorySortMode").value=c.sort_mode||"manual";$("categoryDisplay").value=c.display_mode||"grid";$("categoryImage").value=c.image_url||"";$("categoryCover").value=c.cover_image_url||"";$("categoryDescription").value=c.description||"";$("categoryActive").checked=c.is_active!==false;$("categoryPublished").checked=c.is_published!==false;$("categoryFeatured").checked=c.is_featured===true;$("categoryOutOfStock").checked=c.show_out_of_stock===true;$("categoryForm").scrollIntoView({behavior:"smooth",block:"center"});}
async function addCategory(event){event.preventDefault();const name=$("newCategoryName").value.trim();if(!name)return;try{await api(API.categories,{method:"POST",body:JSON.stringify({action:$("categoryEditId").value?"save":"add",id:$("categoryEditId").value||undefined,name,slug:$("categorySlug").value,description:$("categoryDescription").value,parent_id:$("categoryParent").value||null,sort_order:Number($("categorySort").value),products_per_page:Number($("categoryPageSize").value),sort_mode:$("categorySortMode").value,display_mode:$("categoryDisplay").value,image_url:$("categoryImage").value,cover_image_url:$("categoryCover").value,is_active:$("categoryActive").checked,is_published:$("categoryPublished").checked,is_featured:$("categoryFeatured").checked,show_out_of_stock:$("categoryOutOfStock").checked})});clearCategoryForm();toast("تم حفظ القسم.");await loadAll();}catch(e){toast(e.message);}}
async function deleteCategory(name){if(!confirm(`حذف القسم «${name}»؟ لن يُحذف المنتج، لكن يجب نقل منتجات هذا القسم أولاً.`))return;try{await api(`${API.categories}?name=${encodeURIComponent(name)}`,{method:"DELETE"});toast("تم حذف القسم.");await loadAll();}catch(e){toast(e.message);}}
async function loadServices(){const host=$("servicesStatusList");if(!host)return;host.textContent="جارٍ فحص الخدمات…";try{const r=await api("/.netlify/functions/integrations-admin");state.serviceData=r;host.innerHTML=(r.services||[]).map(s=>`<article class="low-stock-row"><div><strong>${esc(s.name)}</strong><small>${esc(s.note)}</small><small>الإعداد: ${s.configured===true?"موجود":s.configured===false?"غير مكتمل":"غير مطلوب/غير مفحوص"} · الاتصال: ${esc(s.connection)}</small><small>حد الخطة: ${s.budget?.monthly_limit??"غير محدد"} ${esc(s.budget?.unit_label||"")} · تنبيه عند ${Number(s.budget?.warning_percent||80)}%</small></div><a class="button button-outline" href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">لوحة الخدمة</a></article>`).join("");const usageHost=$("internalUsageList");if(usageHost)usageHost.innerHTML=(r.internalUsage||[]).length?(r.internalUsage||[]).map(x=>`<div class="low-stock-row"><strong>${esc(x.feature_key)}</strong><span>${Number(x.usage_count).toLocaleString("ar-YE")} عملية · ${Number(x.usage_units).toLocaleString("ar-YE")} وحدة · ${Number(x.days)} يوم مسجل</span></div>`).join(""):'<p class="muted">لا توجد عدادات داخلية مسجلة بعد.</p>';const budget=$("serviceBudgetEditor");budget.innerHTML=(r.services||[]).map(s=>`<div class="low-stock-row"><div><strong>${esc(s.name)}</strong></div><label>الحد الشهري<input class="field" type="number" min="0" step="0.01" data-budget-limit="${esc(s.key)}" value="${s.budget?.monthly_limit??""}" placeholder="غير محدد"></label><label>وحدة القياس<input class="field" data-budget-unit="${esc(s.key)}" value="${esc(s.budget?.unit_label||"")}" maxlength="40"></label><label>نسبة التنبيه %<input class="field" type="number" min="1" max="100" data-budget-warning="${esc(s.key)}" value="${Number(s.budget?.warning_percent||80)}"></label></div>`).join("");}catch(e){host.textContent=e.message;}}
async function saveServiceBudgets(){const host=$("serviceBudgetMessage");try{const rows=[...document.querySelectorAll("[data-budget-limit]")].map(x=>({service_key:x.dataset.budgetLimit,monthly_limit:x.value===""?null:Number(x.value),unit_label:document.querySelector(`[data-budget-unit="${CSS.escape(x.dataset.budgetLimit)}"]`)?.value||"",warning_percent:Number(document.querySelector(`[data-budget-warning="${CSS.escape(x.dataset.budgetLimit)}"]`)?.value||80)}));await api("/.netlify/functions/integrations-admin",{method:"POST",body:JSON.stringify({budgets:rows})});host.textContent="تم حفظ حدود التنبيه المرجعية.";await loadServices();}catch(e){host.textContent=e.message;}}

function renderCoupons() {
  const host = $("couponsList"); if (!host) return;
  host.innerHTML = state.coupons.length ? state.coupons.map(c => {
    const now = Date.now(), starts = c.starts_at ? new Date(c.starts_at).getTime() : 0, ends = c.expires_at ? new Date(c.expires_at).getTime() : Infinity;
    const activeNow = c.active && starts <= now && ends >= now && (c.max_uses == null || Number(c.used_count || 0) < Number(c.max_uses));
    const validity = !c.active ? "متوقف" : starts > now ? "لم يبدأ بعد" : ends < now ? "منتهي" : c.max_uses != null && Number(c.used_count || 0) >= Number(c.max_uses) ? "اكتمل حد الاستخدام" : "فعال الآن";
    return `<div class="low-stock-row"><div><strong>${esc(c.code)}</strong><small>${c.discount_type === "percentage" ? `${c.discount_value}%` : money(c.discount_value)} · مستخدم ${Number(c.used_count || 0)} مرة · ${validity}${activeNow ? " ✓" : ""}</small><small>${c.starts_at ? `يبدأ ${new Date(c.starts_at).toLocaleDateString("ar-YE")}` : "متاح من الآن"} · ${c.expires_at ? `ينتهي ${new Date(c.expires_at).toLocaleDateString("ar-YE")}` : "بلا تاريخ انتهاء"}</small></div><button class="button button-outline" data-coupon-edit="${esc(c.id)}">تعديل</button><button class="button button-outline" data-coupon-delete="${esc(c.id)}">حذف</button></div>`;
  }).join("") : '<div class="empty-state">لا توجد كوبونات.</div>';
  host.querySelectorAll("[data-coupon-edit]").forEach(b => b.addEventListener("click", () => editCoupon(b.dataset.couponEdit)));
  host.querySelectorAll("[data-coupon-delete]").forEach(b => b.addEventListener("click", () => deleteCoupon(b.dataset.couponDelete)));
}
function clearCouponForm() { $("couponForm").reset(); $("couponId").value = ""; $("couponActive").checked = true; }
function editCoupon(id) { const c = state.coupons.find(x => x.id === id); if (!c) return; $("couponId").value=c.id; $("couponCode").value=c.code; $("couponType").value=c.discount_type; $("couponValue").value=c.discount_value; $("couponMin").value=c.min_order_amount; $("couponMax").value=c.max_uses || ""; $("couponStart").value=c.starts_at ? new Date(c.starts_at).toISOString().slice(0,16) : ""; $("couponExpiry").value=c.expires_at ? new Date(c.expires_at).toISOString().slice(0,16) : ""; $("couponMaxDiscount").value=c.max_discount_amount ?? ""; $("couponFirstOrder").checked=c.first_order_only===true; $("couponAllowPromotions").checked=c.allow_with_promotions===true; $("couponActive").checked=c.active; switchTab("couponsTab"); }
async function saveCoupon(event) { event.preventDefault(); try { await api(API.finance,{method:"POST",body:JSON.stringify({action:"coupon_save",coupon:{id:$("couponId").value || undefined,code:$("couponCode").value,discount_type:$("couponType").value,discount_value:Number($("couponValue").value),min_order_amount:Number($("couponMin").value),max_uses:$("couponMax").value ? Number($("couponMax").value) : null,starts_at:$("couponStart").value ? new Date($("couponStart").value).toISOString() : null,expires_at:$("couponExpiry").value ? new Date($("couponExpiry").value).toISOString() : null,max_discount_amount:$("couponMaxDiscount").value===""?null:Number($("couponMaxDiscount").value),first_order_only:$("couponFirstOrder").checked,allow_with_promotions:$("couponAllowPromotions").checked,include_product_ids:$("couponIncludeProducts").value,include_category_ids:$("couponIncludeCategories").value,exclude_product_ids:$("couponExcludeProducts").value,exclude_category_ids:$("couponExcludeCategories").value,active:$("couponActive").checked}})}); toast("تم حفظ الكوبون."); clearCouponForm(); await loadAll(); } catch(e) { toast(e.message); } }
async function deleteCoupon(id) { if (!confirm("حذف هذا الكوبون؟")) return; try { await api(API.finance,{method:"POST",body:JSON.stringify({action:"coupon_delete",id})}); await loadAll(); toast("تم حذف الكوبون."); } catch(e) { toast(e.message); } }
function localDateTime(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Aden", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
  const part = type => parts.find(entry => entry.type === type)?.value || "00";
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
}
function isoDateTime(value) {
  if (!value) return null;
  // The store's promotion clock is fixed to Asia/Aden (UTC+03:00).
  const timestamp = Date.parse(`${value}:00+03:00`);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}
function renderPromotionProductPicker() {
  const host = $("promotionProductsPicker"); if (!host) return;
  const term = ($("promotionProductSearch")?.value || "").trim().toLocaleLowerCase("ar");
  const category = $("promotionProductCategory")?.value || "";
  const rows = state.products.filter(p => (!category || p.category === category) && [p.name,p.num].join(" ").toLocaleLowerCase("ar").includes(term));
  const selected = new Map(state.promotionDraftItems.map(item => [item.product_id, item]));
  host.innerHTML = rows.length ? rows.map(p => {
    const item = selected.get(p.id);
    return `<article class="promotion-product-row ${item ? "selected" : ""}" data-promotion-product="${esc(p.id)}">
      <label class="promotion-product-check"><input type="checkbox" data-promo-check="${esc(p.id)}" ${item ? "checked" : ""}><span>${p.mainImage ? `<img src="${esc(p.mainImage)}" alt="">` : "<span class=\"promotion-image-placeholder\">ل</span>"}<strong>${esc(p.name)}</strong><small>رقم ${esc(p.num)} · ${esc(p.category || "بلا قسم")}</small></span></label>
      <div class="promotion-product-prices"><small>السعر الأصلي: <b>${money(p.price)}</b></small><label>السعر الجديد<input class="field" type="number" min="0" step="1" data-promo-price="${esc(p.id)}" value="${item ? Number(item.new_price) : ""}" placeholder="أدخل السعر"></label><label>قيمة الخصم بالريال<input class="field" type="number" min="0" step="1" data-promo-amount="${esc(p.id)}" value="${item && Number(item.new_price)<Number(p.price) ? Number(p.price)-Number(item.new_price) : ""}" placeholder="قيمة الخصم"></label><label>نسبة الخصم %<input class="field" type="number" min="0" max="100" step="0.01" data-promo-percent="${esc(p.id)}" value="${item && Number(item.new_price)<Number(p.price) ? ((Number(p.price)-Number(item.new_price))*100/Number(p.price)).toFixed(2) : ""}" placeholder="النسبة"></label><small data-promo-saving="${esc(p.id)}">${item && Number(item.new_price)<Number(p.price) ? `التوفير ${money(Number(p.price)-Number(item.new_price))} · خصم ${((Number(p.price)-Number(item.new_price))*100/Number(p.price)).toFixed(1)}%` : "أدخل السعر الجديد أو قيمة الخصم أو نسبته"}</small></div>
      <div class="promotion-product-dates"><label>بداية هذا المنتج<input class="field" type="datetime-local" data-promo-start="${esc(p.id)}" value="${item ? localDateTime(item.starts_at) : ""}"></label><label>نهاية هذا المنتج<input class="field" type="datetime-local" data-promo-end="${esc(p.id)}" value="${item ? localDateTime(item.ends_at) : ""}"></label><label>حالة الخصم<select class="field" data-promo-status="${esc(p.id)}"><option value="active" ${!item || item.status === "active" ? "selected" : ""}>مفعّل</option><option value="paused" ${item?.status === "paused" ? "selected" : ""}>متوقف</option></select></label></div>
    </article>`;
  }).join("") : '<div class="empty-state">لا توجد منتجات مطابقة لبحثك.</div>';
  host.querySelectorAll("[data-promo-check]").forEach(check => check.addEventListener("change", () => {
    const product = state.products.find(p => p.id === check.dataset.promoCheck); if (!product) return;
    if (check.checked) state.promotionDraftItems.push({ product_id: product.id, new_price: "", starts_at: null, ends_at: null, status: "active" });
    else state.promotionDraftItems = state.promotionDraftItems.filter(x => x.product_id !== product.id);
    renderPromotionProductPicker(); updatePromotionCount();
  }));
  const syncDiscount = (productId, source) => {
    const item = state.promotionDraftItems.find(x => x.product_id === productId);
    const product = state.products.find(x => x.id === productId);
    if (!item || !product) return;
    const original = Number(product.price);
    const priceInput = host.querySelector(`[data-promo-price="${CSS.escape(productId)}"]`);
    const amountInput = host.querySelector(`[data-promo-amount="${CSS.escape(productId)}"]`);
    const percentInput = host.querySelector(`[data-promo-percent="${CSS.escape(productId)}"]`);
    let newPrice = Number(priceInput?.value);
    if (source === "amount") {
      const amount = Number(amountInput?.value);
      newPrice = original - amount;
    } else if (source === "percent") {
      const percent = Number(percentInput?.value);
      newPrice = Math.round(original * (1 - percent / 100));
    }
    const valid = Number.isFinite(original) && original > 0 && Number.isFinite(newPrice) && newPrice >= 0 && newPrice < original;
    if (valid) {
      const amount = original - newPrice;
      item.new_price = String(newPrice);
      if (source !== "price" && priceInput) priceInput.value = String(newPrice);
      if (amountInput) amountInput.value = String(amount);
      if (percentInput) percentInput.value = ((amount / original) * 100).toFixed(2);
      const hint = host.querySelector(`[data-promo-saving="${CSS.escape(productId)}"]`);
      if (hint) hint.textContent = `التوفير ${money(amount)} · خصم ${((amount / original) * 100).toFixed(1)}%`;
    } else {
      item.new_price = "";
      const hint = host.querySelector(`[data-promo-saving="${CSS.escape(productId)}"]`);
      if (hint) hint.textContent = "أدخل قيمة صحيحة أقل من السعر الأصلي؛ لا يسمح بخصم سالب أو أكبر من السعر";
      if (source !== "price" && priceInput) priceInput.value = "";
      if (source !== "amount" && amountInput) amountInput.value = "";
      if (source !== "percent" && percentInput) percentInput.value = "";
    }
  };
  host.querySelectorAll("[data-promo-price]").forEach(input => input.addEventListener("input", () => syncDiscount(input.dataset.promoPrice, "price")));
  host.querySelectorAll("[data-promo-amount]").forEach(input => input.addEventListener("input", () => syncDiscount(input.dataset.promoAmount, "amount")));
  host.querySelectorAll("[data-promo-percent]").forEach(input => input.addEventListener("input", () => syncDiscount(input.dataset.promoPercent, "percent")));
  host.querySelectorAll("[data-promo-start]").forEach(input => input.addEventListener("change", () => { const item=state.promotionDraftItems.find(x=>x.product_id===input.dataset.promoStart); if(item)item.starts_at=input.value || null; }));
  host.querySelectorAll("[data-promo-end]").forEach(input => input.addEventListener("change", () => { const item=state.promotionDraftItems.find(x=>x.product_id===input.dataset.promoEnd); if(item)item.ends_at=input.value || null; }));
  host.querySelectorAll("[data-promo-status]").forEach(input => input.addEventListener("change", () => { const item=state.promotionDraftItems.find(x=>x.product_id===input.dataset.promoStatus); if(item)item.status=input.value; }));
  updatePromotionCount();
}
function updatePromotionCount() {
  const node=$("promotionSelectedCount");
  if(node)node.textContent=`${state.promotionDraftItems.length} منتج مختار`;
  renderPromotionPreview();
}
function renderPromotionPreview() {
  const host = $("promotionPreview");
  if (!host) return;
  const selected = state.promotionDraftItems.map(item => ({ item, product: state.products.find(product => product.id === item.product_id) })).filter(row => row.product);
  if (!selected.length) { host.innerHTML = '<p class="muted">ستظهر معاينة المنتجات المختارة وأسعارها المخفضة هنا قبل حفظ العرض.</p>'; return; }
  host.innerHTML = `<div class="promotion-preview-title"><strong>${esc($("promotionName")?.value.trim() || "معاينة العرض")}</strong><span>${selected.length} منتج</span></div><div class="promotion-preview-grid">${selected.map(({item,product}) => {
    const price = Number(item.new_price);
    const valid = Number.isFinite(price) && price >= 0 && price < Number(product.price);
    const saving = valid ? Number(product.price) - price : 0;
    const percent = valid && Number(product.price) > 0 ? (saving * 100 / Number(product.price)).toFixed(1) : "0";
    return `<article class="promotion-preview-card">${product.mainImage ? `<img src="${esc(product.mainImage)}" alt="${esc(product.name)}">` : '<span class="promotion-image-placeholder">ل</span>'}<div><b>${esc(product.name)}</b><small>رقم ${esc(product.num)}</small>${valid ? `<s>${money(product.price)}</s><strong>${money(price)}</strong><small>خصم ${percent}% · توفير ${money(saving)}</small>` : '<small>لم يُحدد سعر خصم صحيح بعد</small>'}</div></article>`;
  }).join("")}</div>`;
}
function renderPromotions() {
  const select=$("promotionProductCategory");
  if(select){ const current=select.value; select.innerHTML='<option value="">كل الأقسام</option>'+state.categories.map(c=>`<option value="${esc(c.name)}">${esc(c.name)}</option>`).join(""); if(state.categories.some(c=>c.name===current))select.value=current; }
  renderPromotionProductPicker();
  const host=$("promotionsList"); if(!host)return;
  const now=Date.now();
  host.innerHTML=state.promotions.length?state.promotions.map(p=>{
    const starts=new Date(p.starts_at).getTime(),ends=new Date(p.ends_at).getTime();
    const status=p.status==="archived"?"مؤرشف":p.status==="paused"?"متوقف":p.status==="draft"?"مسودة":starts>now?"مجدول":ends<=now?"منتهٍ":"نشط";
    const visibility=p.show_on_store===false?"مخفي عن صفحة العروض":"ظاهر في المتجر";
    const pricing=p.apply_discount===false?"الخصم غير مطبّق":"الخصم يطبّق عند تحقق المدة";
    return `<div class="low-stock-row"><div><strong>${esc(p.name)}</strong><small>${status} · ${p.items.length} منتج · ${new Date(p.starts_at).toLocaleDateString("ar-YE")} إلى ${new Date(p.ends_at).toLocaleDateString("ar-YE")}</small><small>${visibility} · ${pricing} · ${p.items.filter(i=>i.status==="paused").length} خصم متوقف</small></div><div class="admin-product-actions">${p.status!=="archived"?`${p.status==="active"?`<button class="button button-outline" data-promo-state="pause" data-promo-id="${esc(p.id)}">إيقاف</button>`:`<button class="button button-outline" data-promo-state="activate" data-promo-id="${esc(p.id)}">تفعيل</button>`}${p.show_on_store===false?`<button class="button button-outline" data-promo-state="show" data-promo-id="${esc(p.id)}">إظهار</button>`:`<button class="button button-outline" data-promo-state="hide" data-promo-id="${esc(p.id)}">إخفاء</button>`}<button class="button button-outline" data-promo-edit="${esc(p.id)}">تعديل</button><button class="button button-outline" data-promo-delete="${esc(p.id)}">حذف / أرشفة</button>`:"<span>أرشيف</span>"}</div></div>`;
  }).join(""):'<div class="empty-state">لا توجد عروض مسجلة بعد.</div>';
  host.querySelectorAll("[data-promo-edit]").forEach(b=>b.addEventListener("click",()=>editPromotion(b.dataset.promoEdit)));
  host.querySelectorAll("[data-promo-delete]").forEach(b=>b.addEventListener("click",()=>deletePromotion(b.dataset.promoDelete)));
  host.querySelectorAll("[data-promo-state]").forEach(b=>b.addEventListener("click",()=>setPromotionState(b.dataset.promoId,b.dataset.promoState)));
}
function clearPromotionForm() {
  $("promotionForm").reset(); $("promotionId").value=""; state.promotionDraftItems=[]; state.uploads.banner="";
  $("promotionFormTitle").textContent="إنشاء عرض جديد"; $("promotionBannerMessage").textContent="اختر صورة ليتم رفعها إلى ImageKit تلقائياً.";
  $("promotionShowOnStore").checked=true; $("promotionApplyDiscount").checked=true; $("promotionBannerTargetType").value="none"; $("promotionBannerTargetId").value=""; $("promotionStatus").value="draft"; $("promotionSort").value="0";
  renderPromotionProductPicker();
}
function editPromotion(id) {
  const p=state.promotions.find(x=>x.id===id); if(!p)return;
  $("promotionId").value=p.id; $("promotionName").value=p.name; $("promotionDescription").value=p.description||"";
  $("promotionStatus").value=p.status; $("promotionStart").value=localDateTime(p.starts_at); $("promotionEnd").value=localDateTime(p.ends_at);
  $("promotionSort").value=p.sort_order||0; $("promotionShowOnStore").checked=p.show_on_store!==false; $("promotionApplyDiscount").checked=p.apply_discount!==false; $("promotionBannerTargetType").value=p.banner_target_type||"none"; $("promotionBannerTargetId").value=p.banner_target_id||""; state.uploads.banner=p.banner_url||"";
  $("promotionBannerMessage").textContent=state.uploads.banner?"بانر العرض محفوظ في ImageKit.":"لا يوجد بانر";
  state.promotionDraftItems=p.items.map(i=>({product_id:i.product_id,new_price:i.new_price,starts_at:i.starts_at,ends_at:i.ends_at,status:i.status}));
  $("promotionFormTitle").textContent=`تعديل العرض: ${p.name}`; renderPromotionProductPicker(); switchTab("promotionsTab"); $("promotionForm").scrollIntoView({behavior:"smooth",block:"start"});
}
async function savePromotion(event) {
  event.preventDefault();
  const button=$("savePromotionButton"); button.disabled=true;
  try {
    const starts=isoDateTime($("promotionStart").value), ends=isoDateTime($("promotionEnd").value);
    if(!starts||!ends||Date.parse(ends)<=Date.parse(starts))throw new Error("حدد مدة عرض صحيحة.");
    if (!state.promotionDraftItems.length) throw new Error("اختر منتجًا واحدًا على الأقل لإضافته إلى العرض.");
    if (state.promotionDraftItems.some(item => String(item.new_price ?? "").trim() === "")) throw new Error("أدخل السعر الجديد أو قيمة الخصم أو نسبته لكل منتج مختار.");
    const items=state.promotionDraftItems.map(item=>({product_id:item.product_id,new_price:Number(item.new_price),starts_at:isoDateTime(item.starts_at),ends_at:isoDateTime(item.ends_at),status:item.status}));
    if(items.some(item=>!Number.isInteger(item.new_price)||item.new_price<0))throw new Error("أدخل أسعار خصم بأعداد صحيحة بالريال اليمني، دون كسور أو قيم سالبة.");
    await api(API.promotions,{method:"POST",body:JSON.stringify({action:"save",promotion:{id:$("promotionId").value||undefined,name:$("promotionName").value.trim(),description:$("promotionDescription").value.trim(),banner_url:state.uploads.banner,status:$("promotionStatus").value,starts_at:starts,ends_at:ends,show_on_store:$("promotionShowOnStore").checked,apply_discount:$("promotionApplyDiscount").checked,banner_target_type:$("promotionBannerTargetType").value,banner_target_id:$("promotionBannerTargetId").value,sort_order:Number($("promotionSort").value||0)},items})});
    toast("تم حفظ العرض ومنتجاته وخصوماته."); clearPromotionForm(); await loadAll();
  } catch(error){toast(error.message);} finally{button.disabled=false;}
}

async function setPromotionState(id, stateName) {
  const labels={activate:"تفعيل العرض؟",pause:"إيقاف الخصم؟",hide:"إخفاء العرض وإيقاف خصمه؟",show:"إظهار العرض وتفعيل خصمه؟"};
  if(!confirm(labels[stateName]||"تأكيد تغيير حالة العرض؟"))return;
  try { await api(API.promotions,{method:"POST",body:JSON.stringify({action:"state",id,state:stateName})}); await loadAll(); toast("تم تحديث حالة العرض."); }
  catch(error){toast(error.message);}
}

async function deletePromotion(id) {
  if(!confirm("حذف العرض؟ إذا ارتبط بطلبات تاريخية سيُؤرشف بدلاً من حذفه لحماية السجلات."))return;
  try{const result=await api(API.promotions,{method:"POST",body:JSON.stringify({action:"delete",id})});await loadAll();toast(result.archived?"تمت أرشفة العرض لحماية الطلبات السابقة.":"تم حذف العرض.");}catch(error){toast(error.message);}
}
async function uploadPromotionBanner(file) {
  if(!file)return;
  try{state.uploads.banner=await uploadImage(file,"banner");$("promotionBannerMessage").textContent="تم رفع البانر إلى ImageKit. سيُحفظ رابطه عند حفظ العرض.";renderPromotionPreview();}
  catch(error){message($("promotionBannerMessage"),error.message,true);}
}

function renderReceipts() {
  const select = $("receiptOrder"); if (!select) return;
  const selected = select.value;
  select.innerHTML = '<option value="">اختر الطلب</option>' + state.orders.map(o => `<option value="${esc(o.id)}">#${esc(o.order_number)} — ${esc(o.customers?.full_name || "عميل")} — المتبقي ${money(remainingForOrder(o.id))}</option>`).join("");
  if (state.orders.some(o => o.id === selected)) select.value = selected;
  $("receiptsList").innerHTML = state.receipts.length ? state.receipts.map(r => {
    const order = state.orders.find(o => o.id === r.order_id);
    return `<div class="low-stock-row"><div><strong>سند رقم ${esc(r.receipt_number || String(r.id).slice(-8))} · ${money(r.amount)} · ${esc(r.payment_method)}</strong><small>الطلب ${esc(order?.order_number || "—")} · ${new Date(r.received_at).toLocaleString("ar-YE")}</small>${r.reference_note ? `<small>المرجع: ${esc(r.reference_note)}</small>` : ""}${r.updated_by ? `<small>آخر تعديل بواسطة ${esc(r.updated_by)}</small>` : ""}</div><span>${esc(r.received_by)}</span><div class="admin-product-actions">${can("receipts.manage") ? `<button class="button button-outline" data-receipt-edit="${esc(r.id)}">تعديل</button>` : ""}<button class="button button-outline" data-receipt-print="${esc(r.id)}">طباعة السند</button>${can("receipts.manage") ? `<button class="button button-outline" data-receipt-delete="${esc(r.id)}">حذف</button>` : ""}</div></div>`;
  }).join("") : '<div class="empty-state">لا توجد إيصالات مسجلة.</div>';
  $("receiptsList").querySelectorAll("[data-receipt-edit]").forEach(b => b.addEventListener("click", () => editReceipt(b.dataset.receiptEdit)));
  $("receiptsList").querySelectorAll("[data-receipt-delete]").forEach(b => b.addEventListener("click", () => deleteReceipt(b.dataset.receiptDelete)));
  $("receiptsList").querySelectorAll("[data-receipt-print]").forEach(b => b.addEventListener("click", () => {
    const receipt = state.receipts.find(x => x.id === b.dataset.receiptPrint);
    const order = state.orders.find(o => o.id === receipt?.order_id);
    if (order && receipt) printOrderDocument(order, "receipt", receipt);
  }));
  updateReceiptBalance();
}
async function editReceipt(id) {
  const receipt = state.receipts.find(x => x.id === id);
  if (!receipt) return;
  const amountText = prompt("المبلغ الصحيح للسند:", String(receipt.amount));
  if (amountText === null) return;
  const amount = Number(amountText);
  if (!Number.isFinite(amount) || amount <= 0) { toast("أدخل مبلغًا موجبًا وصحيحًا."); return; }
  const method = prompt("طريقة الدفع:", receipt.payment_method || "نقدًا");
  if (method === null) return;
  const note = prompt("الملاحظة / المرجع:", receipt.reference_note || "");
  if (note === null) return;
  if (!confirm("سيتم حفظ التعديل مع الاحتفاظ بالقيم السابقة في سجل المراجعة. هل تريد المتابعة؟")) return;
  try {
    await api(API.finance,{method:"POST",body:JSON.stringify({
      action:"receipt_update",receipt_id:id,amount,
      payment_method:method,reference_note:note
    })});
    await loadAll();
    toast("تم تعديل سند القبض وتسجيل التغيير في سجل المراجعة.");
  } catch(e) { toast(e.message); }
}
async function saveReceipt(event) {
  event.preventDefault();
  try {
    const orderId = $("receiptOrder").value;
    const amount = Number($("receiptAmount").value);
    const remaining = remainingForOrder(orderId);
    if (!orderId) throw new Error("اختر الطلب أولًا.");
    if (!Number.isFinite(amount) || amount <= 0 || amount > remaining) throw new Error(`أدخل مبلغًا موجبًا لا يتجاوز الرصيد المتبقي ${money(remaining)}.`);
    await api(API.finance,{method:"POST",body:JSON.stringify({action:"receipt_create",order_id:orderId,amount,payment_method:$("receiptMethod").value,reference_note:$("receiptNote").value})});
    $("receiptAmount").value = ""; $("receiptNote").value = "";
    await loadAll();
    toast("تم تسجيل سند القبض. استخدم زر «طباعة السند» بجانب الإيصال الجديد.");
  } catch(e) { toast(e.message); }
}

async function loadPublishHistory() {
  const host = $("publishStoreHistory");
  if (!host || !state.token) return;
  try {
    const result = await api(API.publish);
    const runs = result.runs || [];
    host.innerHTML = runs.length ? `<strong>آخر عمليات التحديث</strong>${runs.slice(0,5).map(run => `<div class="publish-history-row"><span class="status-badge ${run.status === "success" ? "delivered" : ""}">${run.status === "success" ? "نجح" : "فشل"}</span><span>${new Date(run.created_at).toLocaleString("ar-YE")}</span><span>${Number(run.product_count||0)} منتج · ${Number(run.category_count||0)} تصنيف</span><span>${Number(run.error_count||0)} أخطاء</span></div>`).join("")}` : '<span class="muted">لا توجد عمليات تحديث سابقة.</span>';
  } catch (error) { host.textContent = `تعذر تحميل سجل التحديث: ${error.message}`; }
}

async function updateStorefront() {
  const button = $("publishStoreButton"), status = $("publishStoreStatus");
  if (!button || button.disabled) return;
  const activePromotions = state.promotions.filter(p => p.status === "active").length;
  const preview = `معاينة قبل التحديث:\n${state.products.length} منتج\n${state.categories.length} تصنيف\n${activePromotions} عرض بحالة نشطة\n\nسيتم فحص البيانات المحفوظة في قاعدة البيانات. لا تُحذف أي بيانات عند فشل الفحص.\nهل تريد المتابعة؟`;
  if (!window.confirm(preview)) return;
  button.disabled = true;
  button.textContent = "جارٍ التحقق…";
  status.textContent = "جارٍ التحقق من البيانات والصور والروابط والعروض…";
  try {
    status.textContent = "جارٍ حفظ سجل العملية والتحقق من بيانات المتجر…";
    const result = await api(API.publish, { method: "POST", body: JSON.stringify({ action: "validate-and-refresh" }) });
    status.textContent = `تم التحديث بنجاح · ${new Date(result.run?.finished_at || Date.now()).toLocaleString("ar-YE")} · ${result.summary.active_products} منتج · ${result.summary.categories} تصنيف · لا حاجة إلى إعادة بناء Netlify لأن البيانات ديناميكية.`;
    button.textContent = "تم التحديث ✓";
    await loadAll();
    await loadPublishHistory();
  } catch (error) {
    const errors = error.data?.errors || [];
    const details = errors.slice(0, 5).map(x => x.message).join(" — ");
    status.textContent = errors.length
      ? `توجد أخطاء يجب إصلاحها (${errors.length}): ${details}${errors.length > 5 ? " — توجد تفاصيل إضافية في سجل التحديث." : ""}`
      : `فشل التحديث: ${error.message} لم تُحذف التعديلات المحفوظة. يمكنك إعادة المحاولة بعد معالجة السبب.`;
    button.textContent = "إعادة المحاولة";
    await loadPublishHistory();
  } finally { button.disabled = false; }
}

$("loginForm").addEventListener("submit", login);
$("togglePassword").addEventListener("click", () => {
  const field = $("loginPassword");
  const visible = field.type === "text";
  field.type = visible ? "password" : "text";
  $("togglePassword").textContent = visible ? "إظهار" : "إخفاء";
  $("togglePassword").setAttribute("aria-pressed", String(!visible));
  $("togglePassword").setAttribute("aria-label", visible ? "إظهار كلمة المرور" : "إخفاء كلمة المرور");
});
$("logoutButton").addEventListener("click", logout);
$("refreshButton").addEventListener("click", loadAll);
$("publishStoreButton")?.addEventListener("click", updateStorefront);
$("refreshOwnerNotifications")?.addEventListener("click", loadOwnerNotifications);
$("productForm").addEventListener("submit", saveProduct);
$("inventoryPurchaseForm")?.addEventListener("submit", receiveInventoryPurchase);
$("clearProductButton").addEventListener("click", clearProductForm);
$("mainImageFile").addEventListener("change", e => chooseImage(e, "main"));
$("productDocumentFile")?.addEventListener("change", chooseProductDocument);
$("secondImageFile").addEventListener("change", e => chooseImage(e, "second"));
$("categoryForm").addEventListener("submit", addCategory);
$("categoryClear")?.addEventListener("click",clearCategoryForm);
$("refreshServices")?.addEventListener("click",loadServices);
$("saveServiceBudgets")?.addEventListener("click",saveServiceBudgets);
$("couponForm")?.addEventListener("submit", saveCoupon);
$("expenseForm")?.addEventListener("submit", saveExpense);
$("expenseClear")?.addEventListener("click", clearExpenseForm);
$("deliveryZoneForm")?.addEventListener("submit", saveDeliveryZone);
$("deliveryZoneClear")?.addEventListener("click", clearDeliveryZoneForm);
$("customerForm")?.addEventListener("submit", saveCustomer);
$("customerCancel")?.addEventListener("click", clearCustomerForm);
$("customerSearch")?.addEventListener("input", renderCustomers);

$("applyReportDates")?.addEventListener("click", async () => { if ($("reportStart").value > $("reportEnd").value) return toast("تاريخ البداية يجب أن يسبق تاريخ النهاية."); await loadAll(); });
$("couponClear")?.addEventListener("click", clearCouponForm);
$("promotionForm")?.addEventListener("submit", savePromotion);
$("savePromotionDraftButton")?.addEventListener("click",()=>{ $("promotionStatus").value="draft"; $("promotionForm").requestSubmit(); });
$("clearPromotionButton")?.addEventListener("click", clearPromotionForm);
$("promotionProductSearch")?.addEventListener("input", renderPromotionProductPicker);
$("promotionProductCategory")?.addEventListener("change", renderPromotionProductPicker);
$("promotionSelectAll")?.addEventListener("click", () => { const term=$("promotionProductSearch").value.trim().toLocaleLowerCase("ar"), cat=$("promotionProductCategory").value; const matches=state.products.filter(p=>(!cat||p.category===cat)&&[p.name,p.num].join(" ").toLocaleLowerCase("ar").includes(term)); for(const p of matches)if(!state.promotionDraftItems.some(x=>x.product_id===p.id))state.promotionDraftItems.push({product_id:p.id,new_price:"",starts_at:null,ends_at:null,status:"active"}); renderPromotionProductPicker(); });
$("promotionBannerFile")?.addEventListener("change", e => uploadPromotionBanner(e.target.files?.[0]));
$("promotionName")?.addEventListener("input", renderPromotionPreview);
$("receiptForm")?.addEventListener("submit", saveReceipt);
$("manualReceiptPrint")?.addEventListener("click", printManualReceipt);
$("receiptOrder")?.addEventListener("change", updateReceiptBalance);
$("invoiceDistrict")?.addEventListener("input", renderInvoiceCalculation);
$("invoiceDistrict")?.addEventListener("change", renderInvoiceCalculation);
$("receiptAmount")?.addEventListener("input", () => { const max = Number($("receiptAmount").max || 0); if (max && Number($("receiptAmount").value) > max) $("receiptAmount").setCustomValidity(`المبلغ لا يمكن أن يتجاوز ${money(max)}`); else $("receiptAmount").setCustomValidity(""); });
$("adminProductSearch")?.addEventListener("input", renderProducts);
$("showActiveProducts")?.addEventListener("click", () => showProductList(false));
$("showArchivedProducts")?.addEventListener("click", () => showProductList(true));
$("manualInvoiceForm")?.addEventListener("submit", createManualInvoice);
$("addInvoiceItem")?.addEventListener("click", () => addInvoiceItemRow());
$("validateInvoiceCoupon")?.addEventListener("click", () => validateInvoiceCoupon(true));
$("invoiceGovernorate")?.addEventListener("change", () => { state.invoiceCouponPreview = null; renderInvoiceCalculation(); });
$("manualInvoiceCoupon")?.addEventListener("input", () => { state.invoiceCouponPreview = null; $("invoiceCouponMessage").textContent = "أعد التحقق بعد تغيير كود الخصم."; renderInvoiceCalculation(); });
$("clearInvoiceButton")?.addEventListener("click", clearInvoiceForm);
$("exportOrdersButton")?.addEventListener("click", exportOrdersCsv);
$("orderSearch").addEventListener("input", renderOrders);
$("statusFilter").addEventListener("change", renderOrders);
$("orderSort").addEventListener("change", renderOrders);
document.querySelectorAll("[data-tab]").forEach(button => button.addEventListener("click", () => switchTab(button.dataset.tab)));




async function loadMarketingAndReviews(){
  if(state.role!=="owner")return;
  try{
    const [campaignData,messageData,reviewData,reportData]=await Promise.all([api("/.netlify/functions/marketing-admin"),api("/.netlify/functions/marketing-admin?action=messages"),api("/.netlify/functions/reviews-admin?status=pending"),api("/.netlify/functions/reviews-admin?action=reports")]);
    const campaignHost=$("marketingCampaignList");
    if(campaignHost)campaignHost.innerHTML=(campaignData.campaigns||[]).map(c=>`<article class="low-stock-item"><div><strong>${esc(c.name)}</strong><small>رمز: ${esc(c.campaign_code)} · الحالة: ${esc(c.status)} · UTM: ${esc(c.utm_source)}/${esc(c.utm_medium)}</small><small>صفحة الهبوط: ${esc(c.landing_path)}</small></div><button class="button button-outline" type="button" data-campaign-report="${esc(c.campaign_code)}">تقرير الحملة</button></article>`).join("")||'<p class="muted">لا توجد حملات مسجلة.</p>';
    campaignHost?.querySelectorAll("[data-campaign-report]").forEach(button=>button.addEventListener("click",async()=>{try{const r=await api(`/.netlify/functions/marketing-admin?action=report&campaign_code=${encodeURIComponent(button.dataset.campaignReport)}`);$("marketingCampaignReport").textContent=`الحملة ${r.campaignCode}: ${r.sourceEvents} حدثاً مسجلاً · ${Object.entries(r.counts||{}).map(([k,v])=>`${k}: ${v}`).join(" · ")||"لا توجد أحداث بعد"}`;}catch(e){toast(e.message);}}));
    const messageHost=$("campaignMessagesList");
    if(messageHost)messageHost.innerHTML=(messageData.messages||[]).map(m=>`<article class="low-stock-item"><div><strong>${esc(m.title)}</strong><small>${esc(m.status)} · ${m.scheduled_at?new Date(m.scheduled_at).toLocaleString("ar-YE"):"غير مجدول"} · أرسل ${Number(m.sent_count||0)} · فشل ${Number(m.failed_count||0)}</small><p>${esc(m.body)}</p></div>${["draft","scheduled"].includes(m.status)?`<button class="button button-outline" type="button" data-message-cancel="${esc(m.id)}">إلغاء</button>`:""}</article>`).join("")||'<p class="muted">لا توجد رسائل أو حملات بعد.</p>';
    messageHost?.querySelectorAll("[data-message-cancel]").forEach(button=>button.addEventListener("click",async()=>{button.disabled=true;try{await api("/.netlify/functions/marketing-admin",{method:"POST",body:JSON.stringify({action:"message_cancel",id:button.dataset.messageCancel})});await loadMarketingAndReviews();}catch(e){toast(e.message);button.disabled=false;}}));
    const reviewHost=$("adminReviewsQueue");
    if(reviewHost)reviewHost.innerHTML=(reviewData.reviews||[]).map(r=>`<article class="low-stock-item"><div><strong>${esc(r.product_id)} · ${esc(r.color_name||"لون غير محدد")}</strong><small>المنتج ${r.product_rating}/5 · الجودة ${r.quality_rating}/5 · التوصيل ${r.delivery_rating}/5 · التجربة ${r.experience_rating}/5</small><p>${esc(r.review_text||"بدون تعليق")}</p></div><div><button class="button button-primary" data-review-status="approved" data-review-id="${esc(r.id)}">نشر</button> <button class="button button-outline" data-review-status="rejected" data-review-id="${esc(r.id)}">رفض</button></div></article>`).join("")||'<p class="muted">لا توجد تقييمات بانتظار المراجعة.</p>';
    reviewHost?.querySelectorAll("[data-review-status]").forEach(button=>button.addEventListener("click",async()=>{button.disabled=true;try{await api("/.netlify/functions/reviews-admin",{method:"PATCH",body:JSON.stringify({id:button.dataset.reviewId,status:button.dataset.reviewStatus})});toast(button.dataset.reviewStatus==="approved"?"تم نشر التقييم بعد المراجعة.":"تم رفض التقييم.");await loadMarketingAndReviews();}catch(e){toast(e.message);button.disabled=false;}}));
    const reportHost=$("adminReviewReports");if(reportHost)reportHost.innerHTML=(reportData.reports||[]).map(r=>`<article class="low-stock-item"><div><strong>بلاغ على تقييم ${esc(r.review_id)}</strong><small>${esc(r.reason)} · ${new Date(r.created_at).toLocaleString("ar-YE")}</small></div><div><button class="button button-primary" data-report-state="resolved" data-report-id="${esc(r.id)}">تمت المراجعة</button> <button class="button button-outline" data-report-state="dismissed" data-report-id="${esc(r.id)}">تجاهل</button></div></article>`).join("")||'<p class="muted">لا توجد بلاغات معلقة.</p>';
    reportHost?.querySelectorAll("[data-report-state]").forEach(button=>button.addEventListener("click",async()=>{button.disabled=true;try{await api("/.netlify/functions/reviews-admin",{method:"PATCH",body:JSON.stringify({action:"report",id:button.dataset.reportId,status:button.dataset.reportState})});await loadMarketingAndReviews();}catch(e){toast(e.message);button.disabled=false;}}));
  }catch(e){toast(e.message);}
}
function clearMarketingCampaignForm(){const f=$("marketingCampaignForm");f?.reset();$("marketingCampaignId").value="";$("marketingLandingPath").value="/";$("marketingCampaignStatus").value="draft";}
$("marketingCampaignForm")?.addEventListener("submit",async e=>{
  e.preventDefault();const button=e.currentTarget.querySelector('button[type="submit"]'),status=$("marketingCampaignStatusMessage");button.disabled=true;status.textContent="جارٍ حفظ الحملة…";
  try{const payload={id:$("marketingCampaignId").value||undefined,name:$("marketingCampaignName").value,campaign_code:$("marketingCampaignCode").value,utm_source:$("marketingUtmSource").value,utm_medium:$("marketingUtmMedium").value,utm_campaign:$("marketingUtmName").value,landing_path:$("marketingLandingPath").value,starts_at:isoDateTime($("marketingStartsAt").value)||null,ends_at:isoDateTime($("marketingEndsAt").value)||null,status:$("marketingCampaignStatus").value,description:$("marketingCampaignDescription").value};await api("/.netlify/functions/marketing-admin",{method:"POST",body:JSON.stringify(payload)});status.textContent="تم حفظ بيانات الحملة في قاعدة البيانات.";clearMarketingCampaignForm();await loadMarketingAndReviews();}catch(error){status.textContent=error.message;}finally{button.disabled=false;}
});
$("clearMarketingCampaign")?.addEventListener("click",clearMarketingCampaignForm);

function clearCampaignMessageForm(){const f=$("campaignMessageForm");f?.reset();$("campaignMessageId").value="";$("campaignMessageUrl").value="/";$("campaignMessageStatus").value="draft";}
$("campaignMessageForm")?.addEventListener("submit",async e=>{
  e.preventDefault();const button=e.currentTarget.querySelector('button[type="submit"]'),status=$("campaignMessageStatusText");button.disabled=true;status.textContent="جارٍ حفظ الرسالة…";
  try{const stateValue=$("campaignMessageStatus").value;const scheduled=isoDateTime($("campaignMessageSchedule").value);if(stateValue==="scheduled"&&!scheduled)throw new Error("حدد موعد الإرسال أولاً.");await api("/.netlify/functions/marketing-admin",{method:"POST",body:JSON.stringify({action:"message_save",title:$("campaignMessageTitle").value,body:$("campaignMessageBody").value,image_url:$("campaignMessageImage").value,target_url:$("campaignMessageUrl").value,status:stateValue,scheduled_at:scheduled||null})});status.textContent="تم حفظ الرسالة. ستُرسل في موعدها للمشتركين الموافقين على التسويق فقط.";clearCampaignMessageForm();await loadMarketingAndReviews();}catch(error){status.textContent=error.message;}finally{button.disabled=false;}
});
$("clearCampaignMessage")?.addEventListener("click",clearCampaignMessageForm);

// Homepage settings and drag-and-drop section ordering.
async function experienceApi(path="", options={}) {
  const headers={...(options.headers||{}),Authorization:`Bearer ${state.token}`};
  if(options.body)headers["content-type"]="application/json";
  const r=await fetch(`/.netlify/functions/experience-admin${path}`,{...options,headers,cache:"no-store"});
  const d=await r.json().catch(()=>({}));
  if(!r.ok)throw new Error(d.error||"تعذر تنفيذ العملية.");
  return d;
}
$("homepageSettingsForm")?.addEventListener("submit",async e=>{
  e.preventDefault();
  try {
    const value=JSON.parse($("homepageSettingValue").value);
    await experienceApi("",{method:"POST",body:JSON.stringify({action:"save-homepage",key:$("homepageSettingKey").value,value})});
    toast("تم حفظ إعداد الصفحة.");
  } catch(err) { toast(err instanceof SyntaxError?"صيغة JSON غير صحيحة.":err.message); }
});
$("pushBroadcastForm")?.addEventListener("submit",async e=>{
  e.preventDefault(); const status=$("pushBroadcastStatus"),button=e.currentTarget.querySelector("button[type=submit]");
  button.disabled=true;status.textContent="جارٍ إرسال الإشعار للمشتركين…";
  try {
    const result=await api("/.netlify/functions/admin-push",{method:"POST",body:JSON.stringify({title:$("pushBroadcastTitle").value,message:$("pushBroadcastBody").value,url:$("pushBroadcastUrl").value,category:$("pushBroadcastCategory")?.value||"operational"})});
    status.textContent=`تم الإرسال إلى ${result.sent} جهاز. تعذر الإرسال إلى ${result.failed} من أصل ${result.subscribers}.`;
    e.currentTarget.reset();$("pushBroadcastUrl").value="/";
  } catch(error) { status.textContent=error.message; }
  finally { button.disabled=false; }
});

// Homepage section manager: built-in sections plus custom banners/product collections.
let homepageSectionDraft = [];
const homepageBuiltins = [
  {id:"categories",title:"الأقسام",kind:"builtin"},
  {id:"offers",title:"العروض",kind:"builtin"},
  {id:"products",title:"الأقمشة",kind:"builtin"},
  {id:"trust",title:"مميزات لمسة",kind:"builtin"}
];
function renderHomepageSectionEditor(){
  const host=$("homepageSectionEditor"); if(!host)return;
  host.innerHTML=homepageSectionDraft.map((item,index)=>`<article class="editor-panel homepage-section-row" data-home-section="${esc(item.id)}">
    <div class="section-heading"><strong>${esc(item.title||item.id)}</strong><div class="admin-product-actions"><button class="button button-outline" type="button" data-section-up="${index}" ${index===0?"disabled":""}>↑</button><button class="button button-outline" type="button" data-section-down="${index}" ${index===homepageSectionDraft.length-1?"disabled":""}>↓</button><button class="button button-outline" type="button" data-section-delete="${esc(item.id)}">حذف</button></div></div>
    <div class="admin-form-grid"><label>اسم القسم<input class="field" data-section-title="${esc(item.id)}" value="${esc(item.title||"")}" maxlength="100"></label>
    <label><input type="checkbox" data-section-enabled="${esc(item.id)}" ${item.enabled!==false?"checked":""}> القسم يعمل ويظهر للعملاء</label>
    <label>بداية الظهور (اختياري)<input class="field" type="datetime-local" data-section-start="${esc(item.id)}" value="${item.starts_at?localDateTime(item.starts_at):""}"></label>
    <label>نهاية الظهور (اختياري)<input class="field" type="datetime-local" data-section-end="${esc(item.id)}" value="${item.ends_at?localDateTime(item.ends_at):""}"></label>
    ${item.kind==="custom"?`<label>رفع صورة البانر مباشرة<input class="field" type="file" accept="image/jpeg,image/png,image/webp" data-section-file="${esc(item.id)}"><small class="muted">ترفع تلقائياً إلى مجلد البانرات في ImageKit.</small></label>
    <label>رابط صورة ImageKit<input class="field" data-section-image="${esc(item.id)}" value="${esc(item.image_url||"")}" placeholder="سيُملأ بعد الرفع"></label>
    <label>وجهة الضغط<select class="field" data-section-target-type="${esc(item.id)}"><option value="none" ${item.target_type==="none"?"selected":""}>بدون</option><option value="product" ${item.target_type==="product"?"selected":""}>منتج</option><option value="promotion" ${item.target_type==="promotion"?"selected":""}>عرض محدد</option><option value="offers" ${item.target_type==="offers"?"selected":""}>العروض</option><option value="url" ${item.target_type==="url"?"selected":""}>رابط HTTPS</option></select></label>
    <label>رقم المنتج / الرابط<input class="field" data-section-target="${esc(item.id)}" value="${esc(item.target_id||"")}" maxlength="500"></label>
    <label>المنتجات التي تظهر في القسم<select class="field" multiple size="5" data-section-products="${esc(item.id)}">${state.products.map(p=>`<option value="${esc(p.id)}" ${(item.product_ids||[]).includes(p.id)?"selected":""}>${esc(p.name)} · ${esc(p.num)}</option>`).join("")}</select></label>`:""}</div></article>`).join("");
  host.querySelectorAll("[data-section-title]").forEach(x=>x.addEventListener("change",()=>{const i=homepageSectionDraft.find(v=>v.id===x.dataset.sectionTitle);if(i)i.title=x.value;}));
  host.querySelectorAll("[data-section-enabled]").forEach(x=>x.addEventListener("change",()=>{const i=homepageSectionDraft.find(v=>v.id===x.dataset.sectionEnabled);if(i)i.enabled=x.checked;}));
  host.querySelectorAll("[data-section-start]").forEach(x=>x.addEventListener("change",()=>{const i=homepageSectionDraft.find(v=>v.id===x.dataset.sectionStart);if(i)i.starts_at=isoDateTime(x.value)||null;}));
  host.querySelectorAll("[data-section-end]").forEach(x=>x.addEventListener("change",()=>{const i=homepageSectionDraft.find(v=>v.id===x.dataset.sectionEnd);if(i)i.ends_at=isoDateTime(x.value)||null;}));
  host.querySelectorAll("[data-section-image]").forEach(x=>x.addEventListener("change",()=>{const i=homepageSectionDraft.find(v=>v.id===x.dataset.sectionImage);if(i)i.image_url=x.value.trim();}));
  host.querySelectorAll("[data-section-file]").forEach(x=>x.addEventListener("change",async()=>{const item=homepageSectionDraft.find(v=>v.id===x.dataset.sectionFile),file=x.files?.[0];if(!item||!file)return;try{item.image_url=await uploadImage(file,"banner");renderHomepageSectionEditor();toast("تم رفع بانر القسم إلى ImageKit.");}catch(e){toast(e.message);}}));
  host.querySelectorAll("[data-section-target-type]").forEach(x=>x.addEventListener("change",()=>{const i=homepageSectionDraft.find(v=>v.id===x.dataset.sectionTargetType);if(i)i.target_type=x.value;}));
  host.querySelectorAll("[data-section-target]").forEach(x=>x.addEventListener("change",()=>{const i=homepageSectionDraft.find(v=>v.id===x.dataset.sectionTarget);if(i)i.target_id=x.value.trim();}));
  host.querySelectorAll("[data-section-products]").forEach(x=>x.addEventListener("change",()=>{const i=homepageSectionDraft.find(v=>v.id===x.dataset.sectionProducts);if(i)i.product_ids=[...x.selectedOptions].map(o=>o.value).slice(0,100);}));
  host.querySelectorAll("[data-section-up]").forEach(x=>x.addEventListener("click",()=>{const n=Number(x.dataset.sectionUp);if(n>0){[homepageSectionDraft[n-1],homepageSectionDraft[n]]=[homepageSectionDraft[n],homepageSectionDraft[n-1]];renderHomepageSectionEditor();}}));
  host.querySelectorAll("[data-section-down]").forEach(x=>x.addEventListener("click",()=>{const n=Number(x.dataset.sectionDown);if(n<homepageSectionDraft.length-1){[homepageSectionDraft[n+1],homepageSectionDraft[n]]=[homepageSectionDraft[n],homepageSectionDraft[n+1]];renderHomepageSectionEditor();}}));
  host.querySelectorAll("[data-section-delete]").forEach(x=>x.addEventListener("click",()=>{homepageSectionDraft=homepageSectionDraft.filter(v=>v.id!==x.dataset.sectionDelete);renderHomepageSectionEditor();}));
}
async function loadHomepageSectionEditor(){
  try{
    const data=await experienceApi("?action=homepage");
    const raw=(data.settings||[]).find(x=>x.setting_key==="sections")?.setting_value;
    const saved=Array.isArray(raw)?raw.map((id,i)=>({...homepageBuiltins.find(x=>x.id===id)||{id,title:id,kind:"builtin"},enabled:true,sort_order:i})):(Array.isArray(raw?.items)?raw.items:null);
    if(saved) homepageSectionDraft=saved.map((x,i)=>({...x,sort_order:x.sort_order??i})).sort((a,b)=>a.sort_order-b.sort_order);
    else homepageSectionDraft=homepageBuiltins.map((x,i)=>({...x,enabled:true,sort_order:i}));
    renderHomepageSectionEditor();
  }catch(e){toast(e.message);}
}
$("addHomepageBanner")?.addEventListener("click",()=>{homepageSectionDraft.push({id:`custom-${Date.now()}`,title:"قسم جديد",kind:"custom",enabled:true,target_type:"none",target_id:"",image_url:"",product_ids:[],sort_order:homepageSectionDraft.length});renderHomepageSectionEditor();});
$("saveHomepageSections")?.addEventListener("click",async()=>{
  try{
    const items=homepageSectionDraft.map((x,i)=>({...x,sort_order:i,starts_at:x.starts_at||null,ends_at:x.ends_at||null}));
    for(const x of items)if(x.starts_at&&x.ends_at&&Date.parse(x.ends_at)<=Date.parse(x.starts_at))throw new Error(`تاريخ نهاية قسم ${x.title} يجب أن يكون بعد البداية.`);
    await experienceApi("",{method:"POST",body:JSON.stringify({action:"save-homepage",key:"sections",value:{items}})});
    toast("تم حفظ إعدادات الأقسام وترتيبها.");
  }catch(e){toast(e.message);}
});
const experienceTabButton=document.querySelector('[data-tab="experienceTab"]');
experienceTabButton?.addEventListener("click",()=>{loadHomepageSectionEditor();loadMarketingAndReviews();});
