import { verifySession } from "./_shared/auth.mjs";
import { supabaseFetch, json, safeError } from "./_shared/supabase.mjs";
export default async request=>{
  const session=await verifySession(request); if(!session)return json({error:"يلزم تسجيل دخول المالك."},401);
  try{
    if(request.method==="GET"){
      const u=new URL(request.url),status=u.searchParams.get("status")||"pending";
      if(u.searchParams.get("action")==="reports"){
        const reports=await supabaseFetch("product_review_reports?select=id,review_id,reason,status,created_at&status=eq.pending&order=created_at.desc&limit=100");if(!reports.ok)throw new Error("REVIEW_REPORTS_READ_FAILED");return json({reports:await reports.json()});
      }
      if(!["pending","approved","rejected"].includes(status))return json({error:"حالة المراجعة غير صحيحة."},400);
      const r=await supabaseFetch(`product_reviews?select=id,order_id,order_item_id,product_id,variant_id,color_name,product_rating,quality_rating,delivery_rating,experience_rating,review_text,moderation_status,created_at&moderation_status=eq.${status}&order=created_at.desc&limit=100`);
      if(!r.ok)throw new Error("REVIEWS_ADMIN_READ_FAILED"); return json({reviews:await r.json()});
    }
    if(request.method==="PATCH"){
      const b=await request.json(),id=String(b.id||""),status=String(b.status||"");
      if(!/^[0-9a-f-]{36}$/i.test(id))return json({error:"معرّف السجل غير صحيح."},400);
      if(b.action==="report"){
        if(!["resolved","dismissed"].includes(status))return json({error:"حالة البلاغ غير صحيحة."},400);
        const r=await supabaseFetch(`product_review_reports?id=eq.${encodeURIComponent(id)}&status=eq.pending`,{method:"PATCH",headers:{Prefer:"return=representation"},body:JSON.stringify({status})});if(!r.ok)throw new Error("REVIEW_REPORT_UPDATE_FAILED");const rows=await r.json();return json({ok:rows.length>0,updated:rows.length});
      }
      if(!["approved","rejected"].includes(status))return json({error:"بيانات المراجعة غير صحيحة."},400);
      const r=await supabaseFetch(`product_reviews?id=eq.${encodeURIComponent(id)}&moderation_status=eq.pending`,{method:"PATCH",headers:{Prefer:"return=representation"},body:JSON.stringify({moderation_status:status,moderated_at:new Date().toISOString(),moderated_by:session.email})});
      if(!r.ok)throw new Error("REVIEW_MODERATION_FAILED"); const rows=await r.json(); return json({ok:rows.length>0,updated:rows.length});
    }
    return json({error:"الطريقة غير مدعومة."},405,{allow:"GET, PATCH"});
  }catch(e){console.error("reviews-admin",e?.message||"unknown");return json({error:safeError(e)},503);}
};
