import webpush from "web-push";
import { createHash } from "node:crypto";
import { verifySession, hasPermission } from "./_shared/auth.mjs";
import { supabaseFetch, json } from "./_shared/supabase.mjs";
const clean=(v,n)=>String(v??"").trim().slice(0,n);
const hash=v=>createHash("sha256").update(String(v)).digest("hex");
export default async request=>{
  if(request.method!=="POST")return json({error:"الطريقة غير مدعومة."},405,{allow:"POST"});
  try{
    const session=await verifySession(request);
    if(!session||session.role!=="owner"||!hasPermission(session,"orders.view"))return json({error:"غير مصرح."},401);
    const publicKey=process.env.VAPID_PUBLIC_KEY||"",privateKey=process.env.VAPID_PRIVATE_KEY||"",subject=process.env.VAPID_SUBJECT||"";
    if(!publicKey||!privateKey||!subject)return json({error:"إعداد مفاتيح الإشعارات غير مكتمل. لم يتم إرسال أي إشعار."},503);
    const body=await request.json(),title=clean(body.title,100),message=clean(body.message,240),url=clean(body.url||"/",180),category=body.category==="marketing"?"marketing":"operational";
    if(category!=="marketing")return json({error:"إشعارات الطلبات تُرسل لصاحب الطلب فقط من خلال رابط المتابعة. البث العام متاح للحملات التسويقية بموافقة مستقلة فقط."},403);
    if(!title||!message||!url.startsWith("/")||url.startsWith("//"))return json({error:"تحقق من عنوان الإشعار ونصه ورابطه الداخلي."},400);
    const result=await supabaseFetch("customer_order_push_subscriptions?select=id,customer_id,endpoint,subscription&enabled=is.true&marketing_consent=is.true&limit=5000");
    if(!result.ok)throw new Error("PUSH_SUBSCRIPTIONS_READ_FAILED");
    let subscriptions=await result.json();
    subscriptions=subscriptions.filter(x=>x.customer_id);
    webpush.setVapidDetails(subject,publicKey,privateKey);
    const minute=Math.floor(Date.now()/60000),batch=clean(body.idempotency_key,80)||hash(`${category}|${title}|${message}|${url}|${minute}`);
    let sent=0,failed=0,skipped=0,expired=[];
    await Promise.all(subscriptions.map(async row=>{
      const recipientHash=hash(row.endpoint),dedupeKey=hash(`${batch}|${recipientHash}`);
      const log=await supabaseFetch("notification_delivery_log",{method:"POST",headers:{Prefer:"return=minimal"},body:JSON.stringify({dedupe_key:dedupeKey,notification_type:"marketing_broadcast",channel:"web_push",recipient_hash:recipientHash,status:"queued",attempt_count:1})});
      if(log.status===409){skipped++;return;}
      if(!log.ok){failed++;return;}
      try{
        const response=await webpush.sendNotification(row.subscription,JSON.stringify({title,body:message,url}));
        const providerReference=clean(response?.headers?.get?.("location")||"",180);
        await supabaseFetch(`notification_delivery_log?dedupe_key=eq.${encodeURIComponent(dedupeKey)}`,{method:"PATCH",headers:{Prefer:"return=minimal"},body:JSON.stringify({status:"sent",sent_at:new Date().toISOString(),updated_at:new Date().toISOString(),provider_reference:providerReference})});sent++;
      }catch(error){failed++;if(error.statusCode===404||error.statusCode===410)expired.push(row.id);await supabaseFetch(`notification_delivery_log?dedupe_key=eq.${encodeURIComponent(dedupeKey)}`,{method:"PATCH",headers:{Prefer:"return=minimal"},body:JSON.stringify({status:"failed",safe_error_code:`PUSH_${Number(error.statusCode)||"ERROR"}`,updated_at:new Date().toISOString()})});}
    }));
    if(expired.length)await supabaseFetch(`customer_order_push_subscriptions?id=in.(${expired.join(",")})`,{method:"PATCH",body:JSON.stringify({enabled:false}),headers:{Prefer:"return=minimal"}});
    return json({ok:true,sent,failed,skipped,subscribers:subscriptions.length,category});
  }catch(error){console.error("admin-push",error?.message||"unknown");return json({error:"تعذر إرسال الإشعارات. تحقق من الإعدادات وسجل الأخطاء المرجعي."},503);}
};
