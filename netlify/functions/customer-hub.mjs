import { createHash } from "node:crypto";
import { supabaseFetch, json } from "./_shared/supabase.mjs";
const hash=value=>createHash("sha256").update(String(value)).digest("hex");
const clean=(v,n=3000)=>String(v??"").trim().slice(0,n);
const validSubscription=value=>value&&typeof value.endpoint==="string"&&value.endpoint.startsWith("https://")&&value.keys&&typeof value.keys.p256dh==="string"&&typeof value.keys.auth==="string";
async function resolveOrder(token){
  if(!/^[A-Za-z0-9_-]{40,60}$/.test(token))return null;
  const now=new Date().toISOString();
  const r=await supabaseFetch(`order_tracking_access?select=order_id,expires_at&token_hash=eq.${hash(token)}&revoked_at=is.null&expires_at=gt.${encodeURIComponent(now)}&limit=1`);
  if(!r.ok)throw new Error("TRACKING_ACCESS_READ_FAILED");
  const access=(await r.json())?.[0];if(!access)return null;
  const o=await supabaseFetch(`orders?select=id,order_number,customer_id& id=eq.${encodeURIComponent(access.order_id)}&limit=1`.replace("& ","&"));
  if(!o.ok)throw new Error("ORDER_READ_FAILED");
  return (await o.json())?.[0]||null;
}
export default async request=>{
  try{
    if(request.method!=="GET"&&request.method!=="POST"&&request.method!=="PATCH")return json({error:"الطريقة غير مدعومة."},405,{allow:"GET, POST, PATCH"});
    const url=new URL(request.url),body=request.method==="GET"?{}:await request.json().catch(()=>({}));
    const token=clean(url.searchParams.get("token")||body.token,80),order=await resolveOrder(token);
    if(!order)return json({error:"رابط المتابعة غير صالح أو منتهي الصلاحية."},404);
    const tokenHash=hash(token);
    if(request.method==="GET"){
      const [threadRes,notificationRes,prefsRes]=await Promise.all([
        supabaseFetch(`customer_chat_threads?select=id,status&order_id=eq.${order.id}&customer_id=eq.${order.customer_id}&limit=1`),
        supabaseFetch(`customer_order_notifications?select=id,notification_type,title,message,target_path,created_at,read_at&order_id=eq.${order.id}&customer_id=eq.${order.customer_id}&order=created_at.desc&limit=100`),
        supabaseFetch(`customer_order_push_subscriptions?select=order_updates_consent,marketing_consent,enabled&order_id=eq.${order.id}&token_hash=eq.${tokenHash}&limit=1`)
      ]);
      if(!threadRes.ok||!notificationRes.ok||!prefsRes.ok)throw new Error("CUSTOMER_HUB_READ_FAILED");
      let thread=(await threadRes.json())?.[0];
      if(!thread){const created=await supabaseFetch("customer_chat_threads",{method:"POST",headers:{Prefer:"return=representation"},body:JSON.stringify({order_id:order.id,customer_id:order.customer_id})});if(!created.ok)throw new Error("CHAT_THREAD_CREATE_FAILED");thread=(await created.json())?.[0];}
      const messagesRes=await supabaseFetch(`customer_chat_messages?select=id,sender_type,body,created_at,read_at&thread_id=eq.${thread.id}&order=created_at.asc&limit=300`);
      if(!messagesRes.ok)throw new Error("CHAT_MESSAGES_READ_FAILED");
      return json({ok:true,threadId:thread.id,messages:await messagesRes.json(),notifications:await notificationRes.json(),pushPreferences:(await prefsRes.json())?.[0]||{order_updates_consent:false,marketing_consent:false,enabled:false},vapidPublicKey:process.env.VAPID_PUBLIC_KEY||""},200,{"cache-control":"no-store"});
    }
    if(request.method==="PATCH"){
      const id=clean(body.id,36);if(!/^[0-9a-f-]{36}$/i.test(id))return json({error:"الإشعار غير صحيح."},400);
      const r=await supabaseFetch(`customer_order_notifications?id=eq.${id}&order_id=eq.${order.id}&customer_id=eq.${order.customer_id}&read_at=is.null`,{method:"PATCH",headers:{Prefer:"return=representation"},body:JSON.stringify({read_at:new Date().toISOString()})});
      if(!r.ok)throw new Error("NOTIFICATION_MARK_READ_FAILED");return json({ok:true,updated:(await r.json()).length>0});
    }
    if(body.action==="chat-message" || (!body.action && body.message)){
      const message=clean(body.message);if(message.length<1)return json({error:"اكتب رسالتك أولاً."},400);
      const tr=await supabaseFetch(`customer_chat_threads?select=id&order_id=eq.${order.id}&customer_id=eq.${order.customer_id}&limit=1`);if(!tr.ok)throw new Error("CHAT_THREAD_READ_FAILED");
      let thread=(await tr.json())?.[0];if(!thread){const c=await supabaseFetch("customer_chat_threads",{method:"POST",headers:{Prefer:"return=representation"},body:JSON.stringify({order_id:order.id,customer_id:order.customer_id})});if(!c.ok)throw new Error("CHAT_THREAD_CREATE_FAILED");thread=(await c.json())?.[0];}
      const r=await supabaseFetch("customer_chat_messages",{method:"POST",headers:{Prefer:"return=representation"},body:JSON.stringify({thread_id:thread.id,sender_type:"customer",body:message})});if(!r.ok)throw new Error("CHAT_MESSAGE_SAVE_FAILED");
      await supabaseFetch(`customer_chat_threads?id=eq.${thread.id}`,{method:"PATCH",headers:{Prefer:"return=minimal"},body:JSON.stringify({updated_at:new Date().toISOString()})});return json({ok:true});
    }
    if(body.action==="push-preferences"){
      const orderConsent=body.order_updates_consent===true,marketingConsent=body.marketing_consent===true;
      const patch={order_updates_consent:orderConsent,marketing_consent:marketingConsent,order_consent_at:orderConsent?new Date().toISOString():null,marketing_consent_at:marketingConsent?new Date().toISOString():null,updated_at:new Date().toISOString()};
      const r=await supabaseFetch(`customer_order_push_subscriptions?order_id=eq.${order.id}&token_hash=eq.${tokenHash}`,{method:"PATCH",headers:{Prefer:"return=representation"},body:JSON.stringify(patch)});if(!r.ok)throw new Error("PUSH_PREFERENCES_UPDATE_FAILED");
      return json({ok:true,updated:(await r.json()).length>0});
    }
    if(body.action==="push-subscribe"){
      const subscription=body.subscription;if(!validSubscription(subscription))return json({error:"اشتراك الإشعارات غير صالح."},400);
      if(body.order_updates_consent!==true)return json({error:"يجب الموافقة على إشعارات تحديثات هذا الطلب أولاً."},400);
      const marketingConsent=body.marketing_consent===true;
      const payload={customer_id:order.customer_id,order_id:order.id,token_hash:tokenHash,subscription,endpoint:subscription.endpoint,enabled:true,order_updates_consent:true,order_consent_at:new Date().toISOString(),marketing_consent:marketingConsent,marketing_consent_at:marketingConsent?new Date().toISOString():null,updated_at:new Date().toISOString()};
      const r=await supabaseFetch("customer_order_push_subscriptions?on_conflict=endpoint,order_id",{method:"POST",headers:{Prefer:"resolution=merge-duplicates,return=minimal"},body:JSON.stringify(payload)});if(!r.ok)throw new Error("PUSH_SUBSCRIPTION_SAVE_FAILED");
      return json({ok:true,message:"تم تفعيل إشعارات هذا الطلب على هذا الجهاز."},201);
    }
    return json({error:"العملية غير معروفة."},400);
  }catch(error){console.error("customer-hub",error?.message||"unknown");return json({error:"تعذر إكمال العملية. حاول مجدداً لاحقاً."},503);}
};
