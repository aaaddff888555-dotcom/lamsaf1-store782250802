const host = document.getElementById("trackingStatus");
const details = document.getElementById("trackingDetails");
const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const money = value => `${Number(value || 0).toLocaleString("en-US")} ريال يمني`;
const token = new URLSearchParams(location.search).get("token") || "";
function date(value){try{return new Intl.DateTimeFormat("ar-YE",{dateStyle:"medium",timeStyle:"short"}).format(new Date(value));}catch{return "—";}}
async function load(){
  if(!token){host.textContent="رابط المتابعة غير مكتمل.";return;}
  try{
    const response=await fetch(`/.netlify/functions/order-tracking?token=${encodeURIComponent(token)}`,{cache:"no-store"});
    const data=await response.json().catch(()=>({}));
    if(!response.ok||!data.ok)throw new Error(data.error||"تعذر تحميل حالة الطلب.");
    const order=data.order;
    host.innerHTML=`<div class="muted">رقم الطلب</div><div class="tracking-number">${esc(order.order_number)}</div><div class="tracking-status">${esc(order.status)}</div><p class="muted">تاريخ الطلب: ${date(order.created_at)} · آخر تحديث: ${date(order.updated_at)}</p>`;
    const history=order.order_status_history||[];
    details.innerHTML=`<h2>سجل حالة الطلب</h2><ol class="tracking-list">${history.map(item=>`<li><strong>${esc(item.new_status)}</strong><time>${date(item.changed_at)}</time></li>`).join("")}</ol><h2>المنتجات</h2>${(order.order_items||[]).map(item=>`<div class="tracking-item"><span>${esc(item.product_name)} · ${esc(item.color)} × ${Number(item.quantity)}</span><strong>${money(item.line_total)}</strong></div>`).join("")}<div class="tracking-item"><span>رسوم التوصيل</span><strong>${money(order.delivery_fee)}</strong></div><div class="tracking-item"><strong>الإجمالي</strong><strong>${money(order.total)}</strong></div><p class="muted">تُحدّث الحالة عند تغييرها من إدارة المتجر. أعد تحميل الصفحة لرؤية آخر تحديث.</p>`;
    details.classList.remove("hidden");
  }catch(error){host.textContent=error.message||"تعذر التحقق من رابط المتابعة.";}
}
load();

const chatBox=document.getElementById("customerChat");
const chatList=document.getElementById("chatMessages");
const chatForm=document.getElementById("chatForm");
const chatStatus=document.getElementById("chatStatus");
const notificationHost=document.getElementById("orderNotifications");
async function loadChat(){
  try{
    const r=await fetch(`/.netlify/functions/customer-hub?token=${encodeURIComponent(token)}`,{cache:"no-store"});
    const d=await r.json(); if(!r.ok) throw new Error(d.error||"تعذر تحميل المحادثة");
    if(d.vapidPublicKey) window.LAMSA_VAPID_PUBLIC_KEY=d.vapidPublicKey;
    const orderConsentBox=document.getElementById("orderPushConsent"),marketingConsentBox=document.getElementById("marketingPushConsent");
    if(orderConsentBox)orderConsentBox.checked=d.pushPreferences?.order_updates_consent===true;
    if(marketingConsentBox)marketingConsentBox.checked=d.pushPreferences?.marketing_consent===true;
    if(notificationHost)notificationHost.innerHTML=(d.notifications||[]).map(n=>`<article class="tracking-item"><div><strong>${esc(n.title)}</strong><p>${esc(n.message)}</p><small>${date(n.created_at)}${n.read_at?" · مقروء":" · جديد"}</small></div>${n.read_at?"":`<button class="button button-outline" data-notification-read="${esc(n.id)}" type="button">تمت القراءة</button>`}</article>`).join("")||'<p class="muted">لا توجد إشعارات بعد.</p>';
    notificationHost?.querySelectorAll("[data-notification-read]").forEach(b=>b.addEventListener("click",async()=>{const rr=await fetch(`/.netlify/functions/customer-hub?token=${encodeURIComponent(token)}`,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({id:b.dataset.notificationRead})});if(rr.ok)loadChat();}));
    chatList.innerHTML=(d.messages||[]).map(m=>`<div class="chat-message ${m.sender_type}"><strong>${m.sender_type==="owner"?"خدمة العملاء":"أنت"}</strong><p>${esc(m.body)}</p><small>${date(m.created_at)}</small></div>`).join("")||'<p class="muted">لا توجد رسائل بعد.</p>';
    chatBox.classList.remove("hidden");
  }catch(e){chatStatus.textContent=e.message;}
}
if(chatForm) chatForm.addEventListener("submit",async e=>{
  e.preventDefault(); const field=document.getElementById("chatMessage"),message=field.value.trim();
  if(!message)return;
  chatStatus.textContent="جارٍ الإرسال…";
  try{const r=await fetch("/.netlify/functions/customer-hub",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({token,message})});const d=await r.json();if(!r.ok)throw new Error(d.error||"تعذر الإرسال");field.value="";chatStatus.textContent="تم إرسال رسالتك.";await loadChat();}
  catch(err){chatStatus.textContent=err.message;}
});
const pushButton=document.getElementById("enablePush");
for(const consentId of ["orderPushConsent","marketingPushConsent"]){const box=document.getElementById(consentId);box?.addEventListener("change",async()=>{try{const response=await fetch("/.netlify/functions/customer-hub",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({token,action:"push-preferences",order_updates_consent:document.getElementById("orderPushConsent")?.checked===true,marketing_consent:document.getElementById("marketingPushConsent")?.checked===true})});const data=await response.json();if(!response.ok)throw new Error(data.error||"تعذر حفظ تفضيلاتك.");chatStatus.textContent=data.updated?"تم تحديث اختيارات الإشعارات.":"سيتم حفظ اختيارك عند تفعيل إشعارات الطلب.";}catch(error){chatStatus.textContent=error.message;box.checked=!box.checked;}});}
if(pushButton) pushButton.addEventListener("click",async()=>{
  try{
    if(!("serviceWorker" in navigator)||!("PushManager" in window)||!("Notification" in window))throw new Error("المتصفح لا يدعم إشعارات Push.");
    const publicKey=window.LAMSA_VAPID_PUBLIC_KEY||"";
    if(!publicKey)throw new Error("خدمة إرسال Push لم تُهيأ بعد؛ يمكنك متابعة الطلب من هذه الصفحة دون تفعيلها.");
    const orderConsent=document.getElementById("orderPushConsent")?.checked===true;if(!orderConsent)throw new Error("اختر الموافقة على إشعارات تحديثات الطلب أولاً.");
    const permission=await Notification.requestPermission();if(permission!=="granted")throw new Error("لم تسمح بالإشعارات.");
    const reg=await navigator.serviceWorker.ready;
    const sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:Uint8Array.from(atob(publicKey.replace(/-/g,"+").replace(/_/g,"/")),c=>c.charCodeAt(0))});
    const r=await fetch("/.netlify/functions/customer-hub",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({token,action:"push-subscribe",subscription:sub.toJSON(),order_updates_consent:orderConsent,marketing_consent:document.getElementById("marketingPushConsent")?.checked===true})});
    const d=await r.json();if(!r.ok)throw new Error(d.error||"تعذر حفظ الاشتراك");
    chatStatus.textContent=d.message;
  }catch(e){chatStatus.textContent=e.message;}
});
if(token) loadChat();

if(token) window.setInterval(()=>{if(!document.hidden)loadChat();},30000);
