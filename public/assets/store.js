const API = {
  products: "/.netlify/functions/products",
  categories: "/.netlify/functions/categories",
  orders: "/.netlify/functions/orders",
  deliveryZones: "/.netlify/functions/delivery-zones",
};
const CART_KEY = "lamsa_store_cart_v3";
const FAVORITES_KEY = "lamsa_store_favorites_v1";
const CATALOG_CACHE_KEY = "lamsa_public_catalog_v1";
const CATALOG_CACHE_MAX_AGE = 7 * 24 * 60 * 60 * 1000;
const fmt = (n) => `${Number(n || 0).toLocaleString("en-US")} ريال يمني`;
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const state = { products: [], categories: [], cart: readCart(), favorites: readFavorites(), selectedCategory: "", districts: {}, deliveryZones: [], checkoutKey: "", apiUnavailable: false };
const el = (id) => document.getElementById(id);
const ANALYTICS_ENDPOINT = "/.netlify/functions/store-events";
function getVisitorId() {
  try { let id=localStorage.getItem("lamsa_visitor_id"); if(!id){id=crypto.randomUUID();localStorage.setItem("lamsa_visitor_id",id);} return id; }
  catch { return ""; }
}
function analyticsCartSnapshot() {
  return state.cart.slice(0,30).map(item=>{
    const product=state.products.find(row=>row.id===item.id);
    return {id:item.id,qty:item.qty,name:product?.name||"",item_number:product?.num||"",unit_price:priceFor(product)};
  });
}
function analyticsConsent() { try { return localStorage.getItem("lamsa_analytics_consent") === "yes"; } catch { return false; } }
function recordStoreEvent(eventName, payload={}) {
  try {
    const params=new URLSearchParams(location.search);
    const consent=analyticsConsent();
    const metadata={...(payload.metadata||{}),visitor_id:consent?getVisitorId():"",analytics_consent:consent,path:location.pathname};
    const query=new URLSearchParams();
    for(const key of ["utm_campaign","utm_source","utm_medium"]) if(params.has(key)) query.set(key,params.get(key).slice(0,100));
    const queryString=query.toString();
    fetch(`${ANALYTICS_ENDPOINT}${queryString?`?${queryString}`:""}`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({...payload,metadata,event_name:eventName}),keepalive:true}).catch(()=>{});
  } catch {}
}

function setupAnalyticsConsent(){
  if(analyticsConsent())return;
  let choice=""; try{choice=localStorage.getItem("lamsa_analytics_consent")||"";}catch{}
  if(choice)return;
  const banner=document.createElement("aside"); banner.className="analytics-consent"; banner.setAttribute("role","region"); banner.setAttribute("aria-label","خيارات الخصوصية");
  banner.innerHTML='<p>نستخدم إحصاءات استخدام اختيارية لتحسين المتجر وقياس الحملات. لا نجمع عبارات البحث أو سلوك التصفح التفصيلي إلا بعد موافقتك. يمكنك تغيير اختيارك لاحقاً بمسح تفضيل الخصوصية من هذا الجهاز.</p><div><button type="button" class="button button-primary" data-consent="yes">موافقة</button><button type="button" class="button button-outline" data-consent="no">رفض</button></div>';
  document.body.appendChild(banner);
  banner.querySelectorAll("[data-consent]").forEach(button=>button.addEventListener("click",()=>{try{localStorage.setItem("lamsa_analytics_consent",button.dataset.consent);}catch{}banner.remove();}));
}

function readCart() { try { const v = JSON.parse(localStorage.getItem(CART_KEY)); return Array.isArray(v) ? v.filter(x => x && x.id && Number.isInteger(x.qty) && x.qty > 0) : []; } catch { return []; } }
function readCachedCatalog() {
  try {
    const cached = JSON.parse(localStorage.getItem(CATALOG_CACHE_KEY) || "null");
    if (!cached || !Number.isFinite(cached.savedAt) || Date.now() - cached.savedAt > CATALOG_CACHE_MAX_AGE) return null;
    if (!Array.isArray(cached.products) || !Array.isArray(cached.categories)) return null;
    return cached;
  } catch { return null; }
}
function saveCachedCatalog() {
  try {
    localStorage.setItem(CATALOG_CACHE_KEY, JSON.stringify({
      savedAt: Date.now(), products: state.products, categories: state.categories, deliveryZones: state.deliveryZones,
    }));
  } catch { /* Offline catalogue is an enhancement; never interrupt shopping if storage is full. */ }
}
function applyCatalog(productsData, categoriesData, zonesData) {
  state.products = Array.isArray(productsData?.products) ? productsData.products : state.products;
  state.categories = Array.isArray(categoriesData?.categories) ? categoriesData.categories : state.categories;
  state.deliveryZones = Array.isArray(zonesData?.zones) ? zonesData.zones : state.deliveryZones;
  window.LAMSA_PRODUCT_CATALOG = state.products;
  renderCategoryOptions(); renderProducts(); renderCart();
  saveCachedCatalog();
}
async function fetchWithTimeout(resource, options = {}, timeoutMs = 12000) {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
  try { return await fetch(resource, { ...options, signal: controller.signal }); }
  finally { window.clearTimeout(timeout); }
}
function saveCart() { try { localStorage.setItem(CART_KEY, JSON.stringify(state.cart)); } catch { toast("تعذر حفظ السلة في هذا الجهاز."); } }
function readFavorites() { try { const v = JSON.parse(localStorage.getItem(FAVORITES_KEY)); return Array.isArray(v) ? v.filter(x => typeof x === "string") : []; } catch { return []; } }
function saveFavorites() { try { localStorage.setItem(FAVORITES_KEY, JSON.stringify(state.favorites)); } catch { toast("تعذر حفظ المفضلة في هذا الجهاز."); } const count=String(state.favorites.length); if(el("favoriteCount"))el("favoriteCount").textContent=count; if(el("favoriteHeaderCount"))el("favoriteHeaderCount").textContent=count; }
function toggleFavorite(id) { state.favorites = state.favorites.includes(id) ? state.favorites.filter(x => x !== id) : [...state.favorites, id]; saveFavorites(); renderProducts(); toast(state.favorites.includes(id) ? "أضيف المنتج إلى المفضلة." : "أزيل المنتج من المفضلة."); }
function productUrl(p) { const slug = encodeURIComponent(p.num || p.id); return `${location.origin}/?product=${slug}`; }
async function shareProduct(id) {
  const p = state.products.find(row => row.id === id);
  if (!p) return;
  const url = productUrl(p);
  const text = `منتج من متجر لمسة: ${p.name} · رقم ${p.num || p.id}`;
  try {
    if (navigator.share) await navigator.share({ title: p.name, text, url });
    else if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(url); toast("تم نسخ رابط المنتج للمشاركة."); }
    else throw new Error("share_unavailable");
  } catch (error) {
    if (error?.name === "AbortError") return;
    try { await navigator.clipboard.writeText(url); toast("تم نسخ رابط المنتج للمشاركة."); }
    catch { toast("تعذرت المشاركة من هذا المتصفح."); }
  }
}
let searchRenderTimer = 0;
function scheduleSearchRender() {
  clearTimeout(searchRenderTimer); searchRenderTimer = setTimeout(() => {
    renderProducts();
    const term=el("searchInput").value.trim();
    if(term.length>=2 && analyticsConsent()) recordStoreEvent("search",{metadata:{search_term:term,results_count:filteredProducts().length}});
  }, 450);
}
function toast(message) { const box = el("toast"); box.textContent = message; box.classList.add("show"); clearTimeout(toast.timer); toast.timer = setTimeout(() => box.classList.remove("show"), 2600); }
function setCartCount() { document.querySelectorAll(".cart-count").forEach((n) => n.textContent = state.cart.reduce((sum, x) => sum + x.qty, 0)); }
function publicAvailable(p) { return p.status === "available" && Number(p.stockQty ?? p.stock_qty ?? 1) > 0; }
function priceFor(p) { return Number(p?.offer?.newPrice ?? p?.price ?? 0); }
function productPriceMarkup(p) { return p.offer ? `<div class="offer-price"><s>${fmt(p.offer.oldPrice)}</s><strong>${fmt(p.offer.newPrice)}</strong><span>خصم ${Number(p.offer.discountPercent).toLocaleString("ar-YE")}٪ · وفّر ${fmt(p.offer.discountAmount)}</span></div>` : `<div class="product-price">${fmt(p.price)}</div>`; }
function filteredProducts() {
  const q = el("searchInput").value.trim().toLocaleLowerCase("ar");
  const cat = state.selectedCategory || el("categorySelect").value;
  const sort = el("sortSelect").value;
  const rows = state.products.filter(p => (!cat || (Array.isArray(p.categories)?p.categories:[p.category]).includes(cat)) && [p.name, p.num, p.color].join(" ").toLocaleLowerCase("ar").includes(q));
  rows.sort((a, b) => {
    const d = new Date(a.createdAt || 0) - new Date(b.createdAt || 0);
    return sort === "oldest" ? d : -d;
  });
  return rows;
}
function renderCategoryOptions() {
  const filter = el("categorySelect");
  const current = filter.value;
  filter.innerHTML = '<option value="">كل الأقسام</option>' + state.categories.map(c => `<option value="${esc(c.name)}">${esc(c.name)}</option>`).join("");
  if (state.categories.some(c => c.name === current)) filter.value = current;
  const chips = [{ name: "جميع الأقسام", value: "" }, ...state.categories.map(c => ({ name: c.name, value: c.name }))];
  el("categoryList").innerHTML = chips.map(c => `<button class="category-chip ${c.value === state.selectedCategory ? "active" : ""}" type="button" data-category="${esc(c.value)}">${esc(c.name)}</button>`).join("");
  el("categoryList").querySelectorAll("button").forEach(button => button.addEventListener("click", () => {
    state.selectedCategory = button.dataset.category || "";
    filter.value = state.selectedCategory;
    renderCategoryOptions();
    renderProducts();
  }));
}
function renderProducts() {
  const list = filteredProducts();
  el("productCount").textContent = `${list.length} منتج`;
  el("productsGrid").innerHTML = list.length ? list.map(p => {
    const available = publicAvailable(p);
    const mainIsPdf = p.mainImage && (String(p.mainImageType || "").toLowerCase() === "application/pdf" || /\.pdf(?:[?#]|$)/i.test(p.mainImage));
    const image = p.mainImage ? (mainIsPdf
      ? `<a class="product-file-link" href="${esc(p.mainImage)}" target="_blank" rel="noopener noreferrer">عرض ملف المنتج</a>`
      : `<img loading="lazy" decoding="async" src="${esc(p.mainImage)}" alt="${esc(p.name)}">`) : '<span class="product-placeholder">ل</span>';
    return `<article class="product-card"><div class="product-image">${image}<span class="product-number">${esc(p.num)}</span>${available ? "" : '<span class="unavailable-label">غير متوفر</span>'}</div><div class="product-body"><h3><a href="${esc(productUrl(p))}" data-product-link="${esc(p.id)}">${esc(p.name)}</a></h3><div class="product-meta">${esc(p.color || "لون متنوع")} · ${esc(p.category || "أخرى")}</div>${p.variants?.length ? `<div class="product-variant-list">${p.variants.map(v=>`<span class="variant-chip">${esc(v.color)}</span>`).join("")}</div>` : ""}${productPriceMarkup(p)}${p.offer ? `<small class="offer-expiry">ينتهي العرض: ${new Date(p.offer.endsAt).toLocaleDateString("ar-YE")}</small>` : ""}<div class="product-actions"><button class="button button-primary" data-add="${esc(p.id)}" ${available ? "" : "disabled"}>${available ? "أضف للسلة +" : "غير متوفر"}</button><button class="button button-outline" data-detail="${esc(p.id)}">التفاصيل</button><button class="button button-outline" data-share-product="${esc(p.id)}" aria-label="مشاركة رابط المنتج">مشاركة</button><button class="button button-outline" data-favorite="${esc(p.id)}" aria-label="إضافة للمفضلة">${state.favorites.includes(p.id) ? "♥" : "♡"}</button></div></div></article>`;
  }).join("") : '<div class="empty-state">لا توجد منتجات مطابقة حاليًا.</div>';
  el("productsGrid").querySelectorAll("[data-add]").forEach(b => b.addEventListener("click", () => addToCart(b.dataset.add)));
  el("productsGrid").querySelectorAll("[data-detail]").forEach(b => b.addEventListener("click", () => showDetail(b.dataset.detail)));
  el("productsGrid").querySelectorAll("[data-share-product]").forEach(b => b.addEventListener("click", () => shareProduct(b.dataset.shareProduct)));
  el("productsGrid").querySelectorAll("[data-favorite]").forEach(b => b.addEventListener("click", () => toggleFavorite(b.dataset.favorite)));
  el("productsGrid").querySelectorAll("[data-product-link]").forEach(a => a.addEventListener("click", e => { e.preventDefault(); history.pushState({productId:a.dataset.productLink}, "", a.href); showDetail(a.dataset.productLink); }));
  renderOffers();
}
function renderOffers() {
  const host = el("offersGrid"), section = el("offers");
  if (!host || !section) return;
  const rows = state.products.filter(p => p.offer && p.offer.showOnStore && publicAvailable(p));
  section.classList.toggle("hidden", rows.length === 0);
  const banner = rows.find(p => p.offer.bannerUrl)?.offer.bannerUrl;
  const bannerHost = el("offersBanner");
  if (bannerHost) {
    bannerHost.classList.toggle("hidden", !banner);
    const offer=rows.find(p=>p.offer.bannerUrl)?.offer;
    let target="#offers";
    if(offer?.bannerTargetType==="product"&&offer.bannerTargetId)target=`/?product=${encodeURIComponent(offer.bannerTargetId)}`;
    else if(offer?.bannerTargetType==="promotion"&&offer.bannerTargetId)target=`#offer-${encodeURIComponent(offer.bannerTargetId)}`;
    else if(offer?.bannerTargetType==="url"&&/^https:\/\//i.test(offer.bannerTargetId||"")){try{const u=new URL(offer.bannerTargetId);if(u.protocol==="https:")target=u.href;}catch{}}
    bannerHost.innerHTML = banner ? `<a href="${esc(target)}"><img loading="lazy" src="${esc(banner)}" alt="عروض متجر لمسة"></a>` : "";
  }
  host.innerHTML = rows.length ? rows.map(p => { const available = publicAvailable(p); return `<article class="product-card" id="offer-${esc(p.offer.promotionId)}"><div class="product-image">${p.mainImage ? `<img loading="lazy" decoding="async" src="${esc(p.mainImage)}" alt="${esc(p.name)}">` : '<span class="product-placeholder">ل</span>'}<span class="product-number">${esc(p.num)}</span><span class="offer-label">عرض</span>${available ? "" : '<span class="unavailable-label">غير متوفر</span>'}</div><div class="product-body"><h3><a href="${esc(productUrl(p))}" data-offer-detail="${esc(p.id)}">${esc(p.name)}</a></h3><div class="product-meta">${esc(p.offer.promotionName || "عرض لمسة")} · ${esc(p.category || "أخرى")}</div>${productPriceMarkup(p)}<small class="offer-expiry">ينتهي: ${new Date(p.offer.endsAt).toLocaleDateString("ar-YE")}</small><div class="product-actions"><button class="button button-primary" data-offer-add="${esc(p.id)}" ${available ? "" : "disabled"}>${available ? "أضف للسلة +" : "غير متوفر"}</button><button class="button button-outline" data-offer-detail="${esc(p.id)}">التفاصيل</button><button class="button button-outline" data-offer-share="${esc(p.id)}">مشاركة</button><button class="button button-outline" data-offer-favorite="${esc(p.id)}" aria-label="إضافة للمفضلة">${state.favorites.includes(p.id) ? "♥" : "♡"}</button></div></div></article>`; }).join("") : "";
  host.querySelectorAll("[data-offer-add]").forEach(b => b.addEventListener("click", () => addToCart(b.dataset.offerAdd)));
  host.querySelectorAll("[data-offer-share]").forEach(b => b.addEventListener("click", () => shareProduct(b.dataset.offerShare)));
  host.querySelectorAll("[data-offer-favorite]").forEach(b => b.addEventListener("click", () => toggleFavorite(b.dataset.offerFavorite)));
  host.querySelectorAll("[data-offer-detail]").forEach(b => b.addEventListener("click", e => { e.preventDefault(); const p=state.products.find(x=>x.id===b.dataset.offerDetail); if(p){ history.pushState({productId:p.id},"",productUrl(p)); showDetail(p.id); } }));
}
function addToCart(id) {
  const p = state.products.find(x => x.id === id);
  if (!p || !publicAvailable(p)) return toast("هذا المنتج غير متوفر حاليًا.");
  const found = state.cart.find(x => x.id === id);
  if (found) found.qty += 1; else state.cart.push({ id, qty: 1 });
  resetCheckoutKey();
  saveCart(); setCartCount(); renderCart(); recordStoreEvent("add_to_cart",{product_id:id,metadata:{quantity:found?found.qty:1,cart:analyticsCartSnapshot()}}); toast("تمت إضافة المنتج إلى السلة.");
}
function cartProducts() {
  return state.cart.map(item => ({ ...item, product: state.products.find(p => p.id === item.id) }))
    .filter(item => item.product && publicAvailable(item.product));
}
function deliveryEstimate() {
  const governorate = governorateValue();
  const district = districtValue();
  const exact = state.deliveryZones.find(z => z.governorate === governorate && z.district === district && z.active !== false);
  const base = state.deliveryZones.find(z => z.governorate === governorate && !z.district && z.active !== false);
  return Number(exact?.fee ?? base?.fee ?? (governorate === "أمانة العاصمة" ? 750 : 1500));
}
function renderCart() {
  const items = cartProducts();
  el("cartItems").innerHTML = items.length ? items.map(({ id, qty, product }) => `
    <div class="cart-row"><div><strong>${esc(product.name)}</strong><small>الصنف ${esc(product.num)} · ${esc(product.color || "غير محدد")}</small><small>${fmt(priceFor(product))} · المجموع ${fmt(priceFor(product) * qty)}${product.offer ? ` · السعر قبل الخصم ${fmt(product.price)}` : ""}</small></div>
    <div class="qty-controls"><button type="button" data-minus="${esc(id)}" aria-label="تقليل الكمية">−</button><b>${qty}</b><button type="button" data-plus="${esc(id)}" aria-label="زيادة الكمية">+</button><button type="button" data-remove="${esc(id)}" aria-label="حذف المنتج">×</button></div></div>`).join("") : '<div class="empty-state">سلتك فارغة. أضف الأقمشة التي ترغب بها.</div>';
  const subtotal = items.reduce((sum, item) => sum + priceFor(item.product) * item.qty, 0);
  const fee = el("customerGovernorate").value ? deliveryEstimate() : null;
  el("cartSummary").innerHTML = `<div class="summary-line"><span>إجمالي المنتجات</span><strong>${fmt(subtotal)}</strong></div><div class="summary-line"><span>رسوم التوصيل التقديرية</span><strong>${fee === null ? "اختر المحافظة" : fmt(fee)}</strong></div><div class="summary-line total"><span>الإجمالي التقديري</span><strong>${fee === null ? "—" : fmt(subtotal + fee)}</strong></div><small class="muted">يعاد احتساب المبلغ والتحقق من المخزون داخل الخادم عند تأكيد الطلب.</small>`;
  el("cartItems").querySelectorAll("[data-minus]").forEach(b => b.addEventListener("click", () => changeQty(b.dataset.minus, -1)));
  el("cartItems").querySelectorAll("[data-plus]").forEach(b => b.addEventListener("click", () => changeQty(b.dataset.plus, 1)));
  el("cartItems").querySelectorAll("[data-remove]").forEach(b => b.addEventListener("click", () => changeQty(b.dataset.remove, 0)));
  setCartCount(); saveFavorites();
}
function changeQty(id, delta) {
  const item = state.cart.find(x => x.id === id);
  if (!item) return;
  if (delta === 0) state.cart = state.cart.filter(x => x.id !== id);
  else if (delta < 0) { item.qty--; if (item.qty <= 0) state.cart = state.cart.filter(x => x.id !== id); }
  else {
    const p = state.products.find(x => x.id === id);
    if (!p || !publicAvailable(p)) { state.cart = state.cart.filter(x => x.id !== id); toast("تمت إزالة منتج لم يعد متوفرًا."); }
    else item.qty++;
  }
  resetCheckoutKey(); saveCart(); renderCart();
}
function showDetail(id) {
  const p = state.products.find(x => x.id === id); if (!p) return;
  recordStoreEvent("product_view",{product_id:id});
  const mainIsPdf = p.mainImage && (String(p.mainImageType || "").toLowerCase() === "application/pdf" || /\.pdf(?:[?#]|$)/i.test(p.mainImage));
  el("productDetail").innerHTML = `<div class="detail-content">${p.mainImage ? (mainIsPdf ? `<a class="product-file-link detail-file-link" href="${esc(p.mainImage)}" target="_blank" rel="noopener noreferrer">فتح ملف المنتج</a>` : `<img class="detail-image" src="${esc(p.mainImage)}" alt="${esc(p.name)}">`) : ""}${p.zoomImage ? `<img class="detail-image" style="margin-top:10px" src="${esc(p.zoomImage)}" alt="تفاصيل ${esc(p.name)}">` : ""}<h3>${esc(p.name)}</h3><p>رقم المنتج: ${esc(p.num)}<br>القسم: ${esc(p.category || "أخرى")}<br>اللون: ${esc(p.color || "غير محدد")}<br>بلد التصنيع: ${esc(p.originCountry || "غير محدد")}</p>${productPriceMarkup(p)}${p.offer ? `<p class="offer-expiry">ينتهي العرض: ${new Date(p.offer.endsAt).toLocaleDateString("ar-YE")}</p>` : ""}<p>${esc(p.desc || "")}</p>${p.documentUrl ? `<p><a class="product-file-link" href="${esc(p.documentUrl)}" target="_blank" rel="noopener noreferrer">فتح ملف المنتج PDF</a></p>` : ""}<p>${publicAvailable(p) ? "المنتج متوفر للطلب." : "هذا المنتج غير متوفر حاليًا."}</p></div>`;
  const favorite = state.favorites.includes(id);
  el("productDetail").insertAdjacentHTML("beforeend", `<div class="product-actions"><button class="button button-outline" id="detailFavorite">${favorite ? "إزالة من المفضلة ♥" : "إضافة للمفضلة ♡"}</button><button class="button button-outline" id="copyProductLink">نسخ رابط المنتج</button><button class="button button-outline" id="shareProductLink">مشاركة المنتج</button></div>`);
  el("detailFavorite").addEventListener("click", () => { toggleFavorite(id); showDetail(id); });
  el("shareProductLink").addEventListener("click", () => shareProduct(id));
  el("copyProductLink").addEventListener("click", async () => { try { await navigator.clipboard.writeText(productUrl(p)); toast("تم نسخ رابط المنتج."); } catch { toast("تعذر نسخ الرابط من هذا المتصفح."); } });
  el("productDetail").insertAdjacentHTML("beforeend", `<section class="product-reviews" aria-labelledby="productReviewsTitle"><h3 id="productReviewsTitle">تقييمات العملاء</h3><div id="productReviewSummary" class="muted">جارٍ تحميل التقييمات…</div><div id="productReviewList"></div><form id="verifiedReviewForm" class="verified-review-form"><h4>أرسل تقييمك بعد استلام الطلب</h4><p class="muted">نقبل التقييمات للطلبات التي تم تسليمها فقط. ستتم مراجعة التقييم قبل نشره.</p><label>رقم الطلب<input class="field" name="order_number" inputmode="numeric" required maxlength="16"></label><label>رقم الهاتف المستخدم في الطلب<input class="field" name="phone" inputmode="tel" required maxlength="20"></label><div class="review-rating-grid">${[["product_rating","تقييم المنتج"],["quality_rating","الجودة"],["delivery_rating","التوصيل"],["experience_rating","تجربة الشراء"]].map(([name,label])=>`<label>${label}<select class="field" name="${name}" required><option value="">اختر من 1 إلى 5</option><option value="5">5 - ممتاز</option><option value="4">4 - جيد جداً</option><option value="3">3 - جيد</option><option value="2">2 - مقبول</option><option value="1">1 - ضعيف</option></select></label>`).join("")}</div><label>تعليقك (اختياري)<textarea class="field" name="review_text" rows="3" maxlength="1200"></textarea></label><button class="button button-primary" type="submit">إرسال التقييم للمراجعة</button><p id="verifiedReviewStatus" class="form-message" role="status"></p></form></section>`);
  loadProductReviews(id);
  el("verifiedReviewForm")?.addEventListener("submit",async event=>{
    event.preventDefault();const form=event.currentTarget,button=form.querySelector('button[type="submit"]'),status=el("verifiedReviewStatus");button.disabled=true;status.textContent="جارٍ التحقق من الطلب وإرسال التقييم…";
    try{const values=Object.fromEntries(new FormData(form).entries());const response=await fetch("/.netlify/functions/reviews",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({...values,product_id:id})});const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||"تعذر إرسال التقييم.");status.textContent=data.message||"تم استلام التقييم للمراجعة.";form.reset();}
    catch(error){status.textContent=error.message||"تعذر إرسال التقييم. تحقق من بيانات الطلب وحاول مجدداً.";}
    finally{button.disabled=false;}
  });
  el("productDialog").showModal();
}
async function loadProductReviews(productId){
  const summary=el("productReviewSummary"),list=el("productReviewList");if(!summary||!list)return;
  try{const response=await fetch(`/.netlify/functions/reviews?product_id=${encodeURIComponent(productId)}`,{cache:"no-store"});const data=await response.json();if(!response.ok)throw new Error(data.error||"تعذر تحميل التقييمات.");const x=data.summary;summary.textContent=x?`متوسط التقييم ${Number(x.average_product_rating).toFixed(1)} من 5 · ${Number(x.review_count)} تقييماً موثقاً`:"لا توجد تقييمات منشورة لهذا المنتج بعد.";list.innerHTML=(data.reviews||[]).map(r=>`<article class="product-review-item"><strong>${"★".repeat(Number(r.product_rating))}${"☆".repeat(5-Number(r.product_rating))}</strong><p>${esc(r.review_text||"تقييم بدون تعليق")}</p><small>الجودة ${r.quality_rating}/5 · التوصيل ${r.delivery_rating}/5 · تجربة الشراء ${r.experience_rating}/5</small></article>`).join("");}
  catch(error){summary.textContent="تعذر تحميل التقييمات حالياً.";list.textContent="يمكنك المحاولة لاحقاً.";}
}
async function loadDistricts() {
  try { const response = await fetchWithTimeout("/data/districts.json", { cache: "force-cache" }, 8000); if (!response.ok) throw new Error("districts_unavailable"); state.districts = await response.json(); }
  catch { state.districts = {}; }
}
function configureDistricts() {
  const selection = el("customerGovernorate").value;
  const select = el("customerDistrict"), otherDistrict = el("customerDistrictOther");
  const isOtherGovernorate = selection === "أخرى";
  el("governorateOtherLabel").classList.toggle("hidden", !isOtherGovernorate);
  el("districtSelectLabel").classList.toggle("hidden", isOtherGovernorate);
  el("districtOtherLabel").classList.toggle("hidden", !isOtherGovernorate);
  el("customerGovernorateOther").required = isOtherGovernorate;
  otherDistrict.required = isOtherGovernorate;
  select.required = !isOtherGovernorate;
  select.disabled = !selection || isOtherGovernorate;
  select.innerHTML = selection && !isOtherGovernorate
    ? '<option value="">اختر المديرية</option>' + (state.districts[selection] || []).map(d => `<option>${esc(d)}</option>`).join("") + '<option value="__other">مديرية أخرى</option>'
    : '<option value="">اختر المحافظة أولًا</option>';
  if (isOtherGovernorate) select.value = "";
  else { el("customerGovernorateOther").value = ""; otherDistrict.value = ""; }
}
function governorateValue() {
  return el("customerGovernorate").value === "أخرى" ? el("customerGovernorateOther").value.trim() : el("customerGovernorate").value.trim();
}
function districtValue() {
  const selection = el("customerGovernorate").value;
  return selection === "أخرى" || el("customerDistrict").value === "__other" ? el("customerDistrictOther").value.trim() : el("customerDistrict").value.trim();
}
const CHECKOUT_DRAFT_KEY = "lamsa_checkout_draft_session";
const CHECKOUT_IDEMPOTENCY_KEY = "lamsa_checkout_idempotency_v1";
function readCheckoutKey() {
  try {
    const value = sessionStorage.getItem(CHECKOUT_IDEMPOTENCY_KEY) || "";
    return /^[0-9a-f-]{36}$/i.test(value) ? value : "";
  } catch { return ""; }
}
function getCheckoutKey() {
  if (state.checkoutKey) return state.checkoutKey;
  state.checkoutKey = readCheckoutKey() || crypto.randomUUID();
  try { sessionStorage.setItem(CHECKOUT_IDEMPOTENCY_KEY, state.checkoutKey); } catch {}
  return state.checkoutKey;
}
function resetCheckoutKey() {
  state.checkoutKey = "";
  try { sessionStorage.removeItem(CHECKOUT_IDEMPOTENCY_KEY); } catch {}
}
function saveCheckoutDraft() {
  try {
    const draft = Object.fromEntries(["customerName","customerPhone","customerGovernorate","customerGovernorateOther","customerDistrict","customerDistrictOther","customerAddress","customerOrderNote","checkoutCoupon"].map(id => [id, el(id)?.value || ""]));
    sessionStorage.setItem(CHECKOUT_DRAFT_KEY, JSON.stringify(draft));
  } catch { /* Temporary checkout draft is optional when browser storage is unavailable. */ }
}
function restoreCheckoutDraft() {
  try {
    const draft = JSON.parse(sessionStorage.getItem(CHECKOUT_DRAFT_KEY) || "{}");
    const savedDistrict = typeof draft.customerDistrict === "string" ? draft.customerDistrict : "";
    for (const [id, value] of Object.entries(draft)) {
      if (id !== "customerDistrict" && el(id) && typeof value === "string") el(id).value = value;
    }
    if (el("customerGovernorate").value) {
      configureDistricts();
      const options = [...el("customerDistrict").options].map(option => option.value);
      if (options.includes(savedDistrict)) el("customerDistrict").value = savedDistrict;
      else if (savedDistrict) {
        el("customerDistrict").value = "__other";
        el("customerDistrictOther").value = savedDistrict;
        el("districtOtherLabel").classList.remove("hidden");
        el("customerDistrictOther").required = true;
      }
    }
  } catch { /* Ignore malformed temporary form data. */ }
}
function updateConnectionState() {
  const node = el("connectionNotice");
  if (!node) return;
  const offline = !navigator.onLine || state.apiUnavailable;
  node.textContent = !navigator.onLine
    ? "انقطع الاتصال بالإنترنت. السلة وبيانات النموذج محفوظة مؤقتاً على هذا الجهاز، ولا يمكن تأكيد الطلب حتى عودة الاتصال."
    : state.apiUnavailable
      ? "تعذر الوصول إلى خدمة المتجر حالياً. نعرض آخر بيانات محفوظة، وستتم إعادة المحاولة تلقائياً."
      : "عاد الاتصال بالإنترنت. يمكنك متابعة التسوق وإرسال الطلب بعد التحقق من الخادم.";
  node.classList.toggle("hidden", !offline && node.dataset.wasOffline !== "true");
  node.classList.toggle("online", !offline);
  if (offline) node.dataset.wasOffline = "true";
  else if (node.dataset.wasOffline === "true") { node.classList.remove("hidden"); window.setTimeout(() => { node.classList.add("hidden"); node.dataset.wasOffline = "false"; }, 4500); }
}
function openCart() { el("cartDialog").showModal(); renderCart(); if(state.cart.length)recordStoreEvent("checkout_start",{metadata:{cart_count:state.cart.reduce((n,x)=>n+x.qty,0)}}); }
async function submitOrder(event) {
  event.preventDefault();
  const items = cartProducts();
  if (!items.length) return setCheckoutMessage("السلة فارغة أو لا تحتوي على منتجات متوفرة.", true);
  const customer = {
    full_name: el("customerName").value.trim(), phone: el("customerPhone").value.trim(),
    governorate: governorateValue(), district: districtValue(),
    detailed_address: el("customerAddress").value.trim(),
    order_note: el("customerOrderNote")?.value.trim() || "",
  };
  if (!customer.full_name || !/^[0-9+()\s-]{7,32}$/.test(customer.phone) || customer.governorate.length < 2 || customer.governorate === "أخرى" || customer.district.length < 2 || customer.detailed_address.length < 4) {
    return setCheckoutMessage("أكمل بيانات العميل والعنوان بصورة صحيحة.", true);
  }
  if (!navigator.onLine) return setCheckoutMessage("لا يوجد اتصال بالإنترنت. تم الاحتفاظ بالسلة والبيانات؛ أعد المحاولة عند عودة الاتصال.", true);
  const button = el("submitOrder"); button.disabled = true; button.textContent = "جارٍ التحقق وحفظ الطلب…";
  try {
    const idempotencyKey = getCheckoutKey();
    const response = await fetchWithTimeout(API.orders, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ idempotency_key: idempotencyKey, customer, items: items.map(x => ({ product_id: x.id, quantity: x.qty })), coupon_code: el("checkoutCoupon").value.trim(), customer_note: customer.order_note }),
    }, 15000);
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.ok || !result.whatsappUrl) throw new Error(result.error || "تعذر حفظ الطلب.");
    recordStoreEvent("checkout_complete",{metadata:{order_number:result.order.orderNumber,total:result.order.total}});
    setCheckoutMessage(`تم حفظ طلبك رقم ${result.order.orderNumber}. سيتم فتح واتساب الآن؛ راجع الرسالة واضغط إرسال.`, false);
    state.cart = []; resetCheckoutKey(); el("checkoutCoupon").value = ""; if(el("customerOrderNote")) el("customerOrderNote").value = ""; saveCart(); setCartCount(); renderCart();
    try { sessionStorage.removeItem(CHECKOUT_DRAFT_KEY); } catch {}
    window.location.assign(result.whatsappUrl);
  } catch (error) {
    if (error?.name === "AbortError" || error?.name === "TypeError") { state.apiUnavailable = true; updateConnectionState(); }
    const message = error?.name === "AbortError"
      ? "استغرق الاتصال وقتاً أطول من اللازم. لم يتم تأكيد الطلب، وبياناتك محفوظة؛ حاول مجدداً."
      : error.message || "تعذر إرسال الطلب. حاول مجددًا.";
    setCheckoutMessage(message, true);
    try {
      if (!navigator.onLine) throw new Error("offline");
      const refresh = await fetchWithTimeout(API.products, { cache: "no-store" }, 8000);
      if (refresh.ok) { const data = await refresh.json(); state.products = data.products || []; renderProducts(); }
    } catch { /* keep current display */ }
  } finally { button.disabled = false; button.textContent = "الطلب الآن"; }
}
function setCheckoutMessage(message, isError) { const node = el("checkoutMessage"); node.textContent = message; node.classList.toggle("error", Boolean(isError)); }
async function init() {
  setupAnalyticsConsent();
  recordStoreEvent("page_view",{metadata:{path:location.pathname}});
  document.querySelectorAll(".cart-open").forEach(b => b.addEventListener("click", openCart));
  const openFavorites = () => { const rows = state.products.filter(p => state.favorites.includes(p.id)); el("favoritesItems").innerHTML = rows.length ? rows.map(p => `<article class="product-card"><div class="product-body"><h3>${esc(p.name)}</h3><div class="product-meta">${esc(p.num)} · ${esc(p.color || "")}</div>${productPriceMarkup(p)}<div class="product-actions"><button class="button button-outline" data-fav-detail="${esc(p.id)}">التفاصيل</button><button class="button button-outline" data-fav-remove="${esc(p.id)}">إزالة</button></div></div></article>`).join("") : `<div class="empty-state">لم تضف أي منتج إلى المفضلة بعد.</div>`; el("favoritesItems").querySelectorAll("[data-fav-detail]").forEach(b => b.addEventListener("click", () => { el("favoritesDialog").close(); showDetail(b.dataset.favDetail); })); el("favoritesItems").querySelectorAll("[data-fav-remove]").forEach(b => b.addEventListener("click", () => { toggleFavorite(b.dataset.favRemove); openFavorites(); })); el("favoritesDialog").showModal(); document.querySelector(".customer-menu")?.removeAttribute("open"); };
  el("favoritesOpen")?.addEventListener("click", openFavorites); el("favoritesHeaderOpen")?.addEventListener("click", openFavorites);
  document.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => el(b.dataset.close).close()));
  el("searchInput").addEventListener("input", scheduleSearchRender);
  el("categorySelect").addEventListener("change", () => { state.selectedCategory = el("categorySelect").value; renderCategoryOptions(); renderProducts(); });
  el("sortSelect").addEventListener("change", renderProducts);
  el("customerGovernorate").addEventListener("change", () => { configureDistricts(); renderCart(); resetCheckoutKey(); });
  el("customerGovernorateOther").addEventListener("input", () => { renderCart(); resetCheckoutKey(); });
  el("customerDistrict").addEventListener("change", () => { const other = el("customerDistrict").value === "__other"; el("districtOtherLabel").classList.toggle("hidden", !other); el("customerDistrictOther").required = other; renderCart(); resetCheckoutKey(); });
  el("customerDistrictOther").addEventListener("input", () => { renderCart(); resetCheckoutKey(); });
  el("checkoutForm").addEventListener("submit", submitOrder);
  ["customerName","customerPhone","customerGovernorate","customerGovernorateOther","customerDistrict","customerDistrictOther","customerAddress","customerOrderNote","checkoutCoupon"].forEach(id => {
    const field = el(id);
    field?.addEventListener("input", () => { saveCheckoutDraft(); resetCheckoutKey(); });
    field?.addEventListener("change", () => { saveCheckoutDraft(); resetCheckoutKey(); });
  });
  restoreCheckoutDraft();
  window.addEventListener("offline", updateConnectionState);
  window.addEventListener("online", updateConnectionState);
  updateConnectionState();
  const cachedCatalog = readCachedCatalog();
  if (cachedCatalog) {
    state.products = cachedCatalog.products;
    state.categories = cachedCatalog.categories;
    state.deliveryZones = Array.isArray(cachedCatalog.deliveryZones) ? cachedCatalog.deliveryZones : [];
    window.LAMSA_PRODUCT_CATALOG = state.products;
    renderCategoryOptions(); renderProducts(); renderCart();
    el("productCount").textContent += " · نسخة محفوظة مؤقتاً";
  }
  await loadDistricts(); configureDistricts(); restoreCheckoutDraft();
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/service-worker.js").then(reg=>{window.lamsaServiceWorkerRegistration=reg;}).catch(()=>{});
  }
  try {
    const [productResponse, categoryResponse, zoneResponse] = await Promise.all([
      fetchWithTimeout(API.products, { cache: "no-store" }),
      fetchWithTimeout(API.categories, { cache: "no-store" }),
      fetchWithTimeout(API.deliveryZones, { cache: "no-store" }, 8000).catch(() => null),
    ]);
    if (!productResponse.ok || !categoryResponse.ok) throw new Error("تعذر تحميل بيانات المتجر.");
    const [productData, categoryData, zoneData] = await Promise.all([productResponse.json(), categoryResponse.json(), zoneResponse?.ok ? zoneResponse.json() : Promise.resolve({ zones: [] })]);
    applyCatalog(productData, categoryData, zoneData);
    state.apiUnavailable = false; updateConnectionState();
    saveFavorites();
    const productKey = new URLSearchParams(location.search).get("product");
    if (productKey) { const target = state.products.find(p => String(p.num) === productKey || String(p.id) === productKey); if (target) showDetail(target.id); }
  } catch (error) {
    state.apiUnavailable = true; updateConnectionState();
    if (!cachedCatalog) {
      el("productsGrid").innerHTML = `<div class="empty-state">تعذر الاتصال بخدمة المتجر حالياً. ${esc(error.message || "")} ستظهر المنتجات عند عودة الاتصال أو بعد تحميلها مرة واحدة.</div>`;
      el("productCount").textContent = "الاتصال بالخدمة غير متاح";
    }
  }
  let refreshInProgress = false;
  const refreshLiveCatalog = async () => {
    if (refreshInProgress || document.hidden) return;
    refreshInProgress = true;
    try {
      if (!navigator.onLine) return;
      const [productsResponse, categoriesResponse, zonesResponse] = await Promise.all([
        fetchWithTimeout(API.products, { cache: "no-store" }),
        fetchWithTimeout(API.categories, { cache: "no-store" }),
        fetchWithTimeout(API.deliveryZones, { cache: "no-store" }, 8000).catch(() => null),
      ]);
      if (!productsResponse.ok || !categoriesResponse.ok) return;
      const [productsData, categoriesData, zonesData] = await Promise.all([
        productsResponse.json(), categoriesResponse.json(), zonesResponse?.ok ? zonesResponse.json() : Promise.resolve({ zones: state.deliveryZones }),
      ]);
      applyCatalog(productsData, categoriesData, zonesData);
      state.apiUnavailable = false; updateConnectionState();
    } catch { state.apiUnavailable = true; updateConnectionState(); /* keep the last verified catalogue during temporary network loss */ }
    finally { refreshInProgress = false; }
  };
  window.addEventListener("pagehide",()=>{if(state.cart.length)recordStoreEvent("cart_abandoned",{metadata:{cart:analyticsCartSnapshot(),cart_count:state.cart.reduce((n,x)=>n+x.qty,0)}});});
  window.addEventListener("focus", refreshLiveCatalog);
  window.addEventListener("online", refreshLiveCatalog);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refreshLiveCatalog(); });
  window.setInterval(refreshLiveCatalog, 120000);
  setCartCount(); saveFavorites();
}
window.addEventListener("popstate", () => { const key = new URLSearchParams(location.search).get("product"); const target = state.products.find(p => String(p.num) === key || String(p.id) === key); if (target) showDetail(target.id); else if (el("productDialog").open) el("productDialog").close(); });
init();
