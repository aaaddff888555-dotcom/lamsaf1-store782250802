import webpush from "web-push";
import { createHash, createHmac } from "node:crypto";
import { supabaseFetch } from "./_shared/supabase.mjs";
const hash=v=>createHash("sha256").update(String(v)).digest("hex");
async function claimDelivery(dedupeKey,notificationType,recipientHash){
  const created=await supabaseFetch("notification_delivery_log",{method:"POST",headers:{Prefer:"return=minimal"},body:JSON.stringify({dedupe_key:dedupeKey,notification_type:notificationType,channel:"web_push",recipient_hash:recipientHash,status:"queued",attempt_count:1})});
  if(created.ok)return true;
  if(created.status!==409)return false;
  const prior=await supabaseFetch(`notification_delivery_log?select=id,status,attempt_count&dedupe_key=eq.${dedupeKey}&limit=1`);
  if(!prior.ok)return false;const row=(await prior.json())?.[0];
  if(!row||row.status!=="failed"||Number(row.attempt_count)>=3)return false;
  const retry=await supabaseFetch(`notification_delivery_log?id=eq.${row.id}&status=eq.failed&attempt_count=eq.${row.attempt_count}`,{method:"PATCH",headers:{Prefer:"return=representation"},body:JSON.stringify({status:"queued",attempt_count:Number(row.attempt_count)+1,updated_at:new Date().toISOString(),safe_error_code:""})});
  return retry.ok&&(await retry.json()).length>0;
}
export const config={schedule:"*/2 * * * *"};
export default async function dispatchOrderPush(){
  const publicKey=process.env.VAPID_PUBLIC_KEY||"",privateKey=process.env.VAPID_PRIVATE_KEY||"",subject=process.env.VAPID_SUBJECT||"";
  if(!publicKey||!privateKey||!subject)return new Response("push_not_configured",{status:200});
  webpush.setVapidDetails(subject,publicKey,privateKey);
  const pending=await supabaseFetch("customer_order_notifications?select=id,order_id,title,message,target_path,dedupe_key&order=created_at.asc&limit=100");
  if(!pending.ok)throw new Error("ORDER_NOTIFICATIONS_READ_FAILED");
  let sent=0,failed=0,skipped=0;
  for(const n of await pending.json()){
    let trackUrl="/";
    const sessionSecret=process.env.LAMSA_SESSION_SECRET||"";
    if(sessionSecret.length>=32){
      const orderRow=await supabaseFetch(`orders?select=id,idempotency_key&id=eq.${n.order_id}&limit=1`);
      if(orderRow.ok){const row=(await orderRow.json())?.[0];if(row?.idempotency_key){const token=createHmac("sha256",sessionSecret).update(`lamsa-order-tracking:v1:${row.idempotency_key}:${row.id}`).digest("base64url");trackUrl=`/track.html?token=${encodeURIComponent(token)}`;}}
    }
    const subs=await supabaseFetch(`customer_order_push_subscriptions?select=id,endpoint,subscription&order_id=eq.${n.order_id}&enabled=is.true&order_updates_consent=is.true&limit=100`);
    if(!subs.ok){failed++;continue;}
    for(const sub of await subs.json()){
      const recipientHash=hash(sub.endpoint),dedupeKey=hash(`${n.dedupe_key}|${recipientHash}`);
      const claimed=await claimDelivery(dedupeKey,"order_status",recipientHash);
      if(!claimed){skipped++;continue;}
      try{
        await webpush.sendNotification(sub.subscription,JSON.stringify({title:n.title,body:n.message,url:trackUrl}));
        await supabaseFetch(`notification_delivery_log?dedupe_key=eq.${dedupeKey}`,{method:"PATCH",headers:{Prefer:"return=minimal"},body:JSON.stringify({status:"sent",sent_at:new Date().toISOString(),updated_at:new Date().toISOString()})});sent++;
      }catch(e){failed++;if(e.statusCode===404||e.statusCode===410)await supabaseFetch(`customer_order_push_subscriptions?id=eq.${sub.id}`,{method:"PATCH",headers:{Prefer:"return=minimal"},body:JSON.stringify({enabled:false})});await supabaseFetch(`notification_delivery_log?dedupe_key=eq.${dedupeKey}`,{method:"PATCH",headers:{Prefer:"return=minimal"},body:JSON.stringify({status:"failed",safe_error_code:`PUSH_${Number(e.statusCode)||"ERROR"}`,updated_at:new Date().toISOString()})});}
    }
  }
  // Scheduled marketing pushes are strictly consent-gated and independently deduplicated per device.
  const due=await supabaseFetch(`marketing_campaign_messages?select=id,title,body,image_url,target_url,idempotency_key&status=eq.scheduled&scheduled_at=lte.${encodeURIComponent(new Date().toISOString())}&channel=eq.web_push&limit=20`);
  if(!due.ok)throw new Error("SCHEDULED_CAMPAIGNS_READ_FAILED");
  for(const campaign of await due.json()){
    const lock=await supabaseFetch(`marketing_campaign_messages?id=eq.${campaign.id}&status=eq.scheduled`,{method:"PATCH",headers:{Prefer:"return=representation"},body:JSON.stringify({status:"processing",updated_at:new Date().toISOString()})});
    if(!lock.ok)continue; if(!(await lock.json()).length)continue;
    const targets=await supabaseFetch("customer_order_push_subscriptions?select=id,endpoint,subscription&enabled=is.true&marketing_consent=is.true&limit=5000");
    if(!targets.ok){await supabaseFetch(`marketing_campaign_messages?id=eq.${campaign.id}`,{method:"PATCH",body:JSON.stringify({status:"failed",updated_at:new Date().toISOString()})});failed++;continue;}
    let campaignSent=0,campaignFailed=0;
    for(const sub of await targets.json()){
      const recipientHash=hash(sub.endpoint),dedupeKey=hash(`${campaign.idempotency_key}|${recipientHash}`);
      const claimed=await claimDelivery(dedupeKey,"marketing_campaign",recipientHash);
      if(!claimed){skipped++;continue;}
      try{
        await webpush.sendNotification(sub.subscription,JSON.stringify({title:campaign.title,body:campaign.body,url:campaign.target_url, ...(campaign.image_url?{icon:campaign.image_url}: {})}));
        await supabaseFetch(`notification_delivery_log?dedupe_key=eq.${dedupeKey}`,{method:"PATCH",headers:{Prefer:"return=minimal"},body:JSON.stringify({status:"sent",sent_at:new Date().toISOString(),updated_at:new Date().toISOString()})});campaignSent++;
      }catch(e){campaignFailed++;if(e.statusCode===404||e.statusCode===410)await supabaseFetch(`customer_order_push_subscriptions?id=eq.${sub.id}`,{method:"PATCH",headers:{Prefer:"return=minimal"},body:JSON.stringify({enabled:false})});await supabaseFetch(`notification_delivery_log?dedupe_key=eq.${dedupeKey}`,{method:"PATCH",headers:{Prefer:"return=minimal"},body:JSON.stringify({status:"failed",safe_error_code:`PUSH_${Number(e.statusCode)||"ERROR"}`,updated_at:new Date().toISOString()})});}
    }
    await supabaseFetch(`marketing_campaign_messages?id=eq.${campaign.id}`,{method:"PATCH",headers:{Prefer:"return=minimal"},body:JSON.stringify({status:campaignFailed?(campaignSent?"partial":"failed"):"sent",sent_count:campaignSent,failed_count:campaignFailed,updated_at:new Date().toISOString()})});
    sent+=campaignSent;failed+=campaignFailed;
  }
  return new Response(JSON.stringify({sent,failed,skipped}),{status:200,headers:{"content-type":"application/json"}});
}
