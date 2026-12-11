import { verifySession } from "./_shared/auth.mjs";
import { supabaseFetch, json, safeError } from "./_shared/supabase.mjs";
const clean=(v,n=140)=>String(v??"").trim().slice(0,n);
export default async request=>{
  const session=await verifySession(request); if(!session)return json({error:"يلزم تسجيل دخول المالك."},401);
  try{
    if(request.method==="GET"){
      const u=new URL(request.url), action=u.searchParams.get("action")||"campaigns";
      if(action==="messages"){
        const r=await supabaseFetch("marketing_campaign_messages?select=*&order=created_at.desc&limit=200"); if(!r.ok)throw new Error("CAMPAIGN_MESSAGES_READ_FAILED"); return json({messages:await r.json()});
      }
      if(action==="campaigns"){
        const r=await supabaseFetch("marketing_campaigns?select=*&order=created_at.desc&limit=200"); if(!r.ok)throw new Error("CAMPAIGNS_READ_FAILED"); return json({campaigns:await r.json()});
      }
      if(action==="report"){
        const code=clean(u.searchParams.get("campaign_code"),80); if(!code)return json({error:"حدد رمز الحملة."},400);
        const r=await supabaseFetch(`campaign_attribution_events?select=event_name,product_id,variant_id,order_id,source,medium,created_at&campaign_code=eq.${encodeURIComponent(code)}&order=created_at.desc&limit=10000`);
        if(!r.ok)throw new Error("CAMPAIGN_REPORT_READ_FAILED"); const rows=await r.json();
        const counts={}; for(const x of rows)counts[x.event_name]=(counts[x.event_name]||0)+1;
        return json({campaignCode:code,sourceEvents:rows.length,counts,byProduct:Object.values(rows.reduce((a,x)=>{if(!x.product_id)return a;const k=`${x.product_id}:${x.variant_id||""}`;a[k]??={productId:x.product_id,variantId:x.variant_id,events:0};a[k].events++;return a;},{}))});
      }
      return json({error:"نوع التقرير غير معروف."},400);
    }
    if(request.method==="POST"){
      const b=await request.json();
      if(b.action==="message_save"){
        const id=clean(b.id,36),title=clean(b.title,140),body=clean(b.body,1200),image=clean(b.image_url,1000),target=clean(b.target_url,500)||"/",status=String(b.status||"draft");
        const scheduled=b.scheduled_at?new Date(b.scheduled_at):null;
        if(title.length<2||body.length<2||!/^https:\/\//i.test(target)&&(!target.startsWith("/")||target.startsWith("//"))||! ["draft","scheduled"].includes(status)||(status==="scheduled"&&(!scheduled||!Number.isFinite(scheduled.getTime())||scheduled.getTime()<Date.now()-60000)))return json({error:"تحقق من عنوان ومحتوى الرسالة والرابط وموعد الإرسال."},400);
        const payload={campaign_id:b.campaign_id||null,title,body,image_url:image.startsWith("https://")?image:"",target_url:target,channel:"web_push",audience:"marketing_consent",scheduled_at:scheduled?.toISOString()||null,status,created_by:session.email,updated_at:new Date().toISOString()};
        const r=await supabaseFetch(id?`marketing_campaign_messages?id=eq.${encodeURIComponent(id)}`:"marketing_campaign_messages",{method:id?"PATCH":"POST",headers:{Prefer:"return=representation"},body:JSON.stringify(payload)});if(!r.ok)throw new Error("CAMPAIGN_MESSAGE_SAVE_FAILED");return json({ok:true,message:(await r.json())[0]||null},id?200:201);
      }
      if(b.action==="message_cancel"){
        const id=clean(b.id,36);if(!/^[0-9a-f-]{36}$/i.test(id))return json({error:"معرّف الرسالة غير صحيح."},400);
        const r=await supabaseFetch(`marketing_campaign_messages?id=eq.${encodeURIComponent(id)}&status=in.(draft,scheduled)`,{method:"PATCH",headers:{Prefer:"return=representation"},body:JSON.stringify({status:"cancelled",updated_at:new Date().toISOString()})});if(!r.ok)throw new Error("CAMPAIGN_MESSAGE_CANCEL_FAILED");return json({ok:true});
      }
      const id=clean(b.id,36),name=clean(b.name),code=clean(b.campaign_code,80).toLowerCase().replace(/[^a-z0-9_-]/g,"");
      const status=String(b.status||"draft"); const allowed=["draft","scheduled","active","paused","ended"];
      if(name.length<2||code.length<3||!allowed.includes(status))return json({error:"أدخل اسم الحملة ورمزاً صحيحاً وحالة معتمدة."},400);
      const landing=clean(b.landing_path,300)||"/"; if(!landing.startsWith("/")||landing.startsWith("//"))return json({error:"مسار صفحة الهبوط يجب أن يكون مساراً داخلياً يبدأ بشرطة واحدة."},400);
      const start=b.starts_at?new Date(b.starts_at):null,end=b.ends_at?new Date(b.ends_at):null;
      if((start&&!Number.isFinite(start.getTime()))||(end&&!Number.isFinite(end.getTime()))||(start&&end&&end<=start))return json({error:"تحقق من تواريخ بداية ونهاية الحملة."},400);
      const payload={campaign_code:code,name,description:clean(b.description,1200),landing_path:landing,utm_source:clean(b.utm_source,100),utm_medium:clean(b.utm_medium,100),utm_campaign:clean(b.utm_campaign,100),starts_at:start?.toISOString()||null,ends_at:end?.toISOString()||null,status,created_by:session.email,updated_at:new Date().toISOString()};
      const path=id?`marketing_campaigns?id=eq.${encodeURIComponent(id)}`:"marketing_campaigns";
      const r=await supabaseFetch(path,{method:id?"PATCH":"POST",headers:{Prefer:"return=representation"},body:JSON.stringify(payload)});
      if(!r.ok)throw new Error("CAMPAIGN_SAVE_FAILED"); return json({ok:true,campaign:(await r.json())[0]||null},id?200:201);
    }
    return json({error:"الطريقة غير مدعومة."},405,{allow:"GET, POST"});
  }catch(e){console.error("marketing-admin",e?.message||"unknown");return json({error:safeError(e)},503);}
};
