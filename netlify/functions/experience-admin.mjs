import { verifySession } from "./_shared/auth.mjs";
import { supabaseFetch, supabaseRpc, json, safeError } from "./_shared/supabase.mjs";

const fail = (message, status=400) => json({error:message},status);
async function rows(path) {
  const r=await supabaseFetch(path);
  if(!r.ok) throw new Error("DATABASE_READ_FAILED");
  return r.json();
}
export default async function handler(request) {
  if(request.method!=="GET" && request.method!=="POST") return fail("Method not allowed",405);
  const session=await verifySession(request);
  if(!session) return fail("يلزم تسجيل دخول المالك.",401);
  try {
    if(request.method==="GET") {
      const action=new URL(request.url).searchParams.get("action")||"overview";
      if(action==="variants") {
        const data=await rows("product_color_variants?select=*&order=created_at.desc");
        return json({variants:data});
      }
      if(action==="homepage") {
        const data=await rows("homepage_settings?select=setting_key,setting_value,updated_at&order=setting_key");
        return json({settings:data});
      }
      if(action==="chats") {
        const threads=await rows("customer_chat_threads?select=id,order_id,customer_id,status,created_at,updated_at&order=updated_at.desc&limit=100");
        const messages=await rows("customer_chat_messages?select=id,thread_id,sender_type,body,created_at,read_at&order=created_at.desc&limit=500");
        return json({threads,messages});
      }
      if(action==="usage") {
        const data=await rows("feature_usage_daily?select=feature_key,usage_date,usage_count,usage_units&order=usage_date.desc&limit=300");
        return json({usage:data});
      }
      const [orders,products,customers,events,variants,usage]=await Promise.all([
        rows("orders?select=id,status,total,created_at,delivered_at&order=created_at.desc&limit=5000"),
        rows("products?select=id,status,price,stock_qty,reserved_qty&deleted_at=is.null&limit=5000"),
        rows("customers?select=id,created_at&limit=5000"),
        rows("customer_analytics_events?select=event_name,created_at&order=created_at.desc&limit=5000"),
        rows("product_color_variants?select=id,status&limit=5000"),
        rows("feature_usage_daily?select=feature_key,usage_date,usage_count,usage_units&order=usage_date.desc&limit=100")
      ]);
      const delivered=orders.filter(x=>x.status==="تم التسليم");
      const revenue=delivered.reduce((s,x)=>s+Number(x.total||0),0);
      const byStatus={}; for(const o of orders) byStatus[o.status]=(byStatus[o.status]||0)+1;
      const daily={}; for(const o of delivered){const d=String(o.delivered_at||o.created_at||"").slice(0,10);daily[d]=(daily[d]||0)+Number(o.total||0);}
      return json({overview:{orders:orders.length,delivered:delivered.length,revenue,customers:customers.length,products:products.length,activeVariants:variants.filter(x=>x.status==="active").length,byStatus,dailyRevenue:Object.entries(daily).sort((a,b)=>a[0].localeCompare(b[0])).slice(-30),events:events.length,lowStock:products.filter(x=>Number(x.stock_qty||0)-Number(x.reserved_qty||0)<=3).length},usage});
    }
    const body=await request.json().catch(()=>null);
    if(!body||typeof body.action!=="string") return fail("بيانات الطلب غير صحيحة.");
    if(body.action==="chat-reply") {
      const threadId=String(body.threadId||""), message=String(body.message||"").trim();
      if(!/^[0-9a-f-]{36}$/i.test(threadId)||message.length<1||message.length>3000) return fail("بيانات الرسالة غير صحيحة.");
      const r=await supabaseFetch("customer_chat_messages",{method:"POST",headers:{Prefer:"return=representation"},body:JSON.stringify({thread_id:threadId,sender_type:"owner",body:message})});
      if(!r.ok) throw new Error("CHAT_REPLY_FAILED");
      await supabaseFetch(`customer_chat_threads?id=eq.${threadId}`,{method:"PATCH",headers:{Prefer:"return=minimal"},body:JSON.stringify({updated_at:new Date().toISOString()})});
      return json({ok:true});
    }
    if(body.action==="save-homepage") {
      const key=String(body.key||"").trim();
      if(!/^(hero|announcement|sections|theme|footer)$/.test(key)) return fail("مفتاح إعداد غير مسموح.");
      let value=body.value;
      if(JSON.stringify(value??null).length>12000) return fail("حجم الإعداد أكبر من المسموح.");
      if(key==="sections" && value && !Array.isArray(value)) {
        if(!Array.isArray(value.items) || value.items.length>30) return fail("قائمة أقسام الصفحة غير صحيحة.");
        const ids=new Set();
        value={items:value.items.map((item,index)=>{
          const id=String(item.id||"").trim().slice(0,80), title=String(item.title||"").trim().slice(0,100);
          if(!id||ids.has(id)||!title) throw new Error("INVALID_HOMEPAGE_SECTION"); ids.add(id);
          const kind=item.kind==="custom"?"custom":"builtin";
          const targetType=["none","product","promotion","offers","url"].includes(item.target_type)?item.target_type:"none";
          const targetId=String(item.target_id||"").trim().slice(0,500);
          if(targetType==="url" && !/^https:\/\/[^\s]+$/i.test(targetId)) throw new Error("INVALID_HOMEPAGE_TARGET");
          const startDate=item.starts_at?new Date(item.starts_at):null, endDate=item.ends_at?new Date(item.ends_at):null;
          if((startDate&&Number.isNaN(startDate.getTime()))||(endDate&&Number.isNaN(endDate.getTime()))) throw new Error("INVALID_HOMEPAGE_DATES");
          const starts=startDate?startDate.toISOString():null, ends=endDate?endDate.toISOString():null;
          if(starts&&ends&&Date.parse(ends)<=Date.parse(starts)) throw new Error("INVALID_HOMEPAGE_DATES");
          return {id,title,kind,enabled:item.enabled!==false,sort_order:index,starts_at:starts,ends_at:ends,
            image_url:String(item.image_url||"").startsWith("https://")?String(item.image_url).slice(0,1000):"",
            target_type:targetType,target_id:targetId,product_ids:Array.isArray(item.product_ids)?item.product_ids.map(x=>String(x).slice(0,80)).slice(0,100):[]};
        })};
      }
      const r=await supabaseFetch("homepage_settings?on_conflict=setting_key",{method:"POST",headers:{Prefer:"resolution=merge-duplicates,return=representation"},body:JSON.stringify({setting_key:key,setting_value:value??{},updated_by:session.email,updated_at:new Date().toISOString()})});
      if(!r.ok) throw new Error("SETTINGS_SAVE_FAILED");
      return json({ok:true});
    }
    if(body.action==="create-variant") {
      const productId=String(body.productId||"").trim(), color=String(body.color||"").trim();
      if(!productId||!color||color.length>80) return fail("حدد المنتج واللون بشكل صحيح.");
      const check=await rows(`products?select=id&id=eq.${encodeURIComponent(productId)}&limit=1`);
      if(!check.length) return fail("المنتج غير موجود.",404);
      const payload={product_id:productId,color_name:color,color_code:String(body.colorCode||"").slice(0,20),image_url:String(body.imageUrl||"").slice(0,1000),item_number:String(body.itemNumber||"").slice(0,60),status:"active"};
      const r=await supabaseFetch("product_color_variants?on_conflict=product_id,color_name",{method:"POST",headers:{Prefer:"resolution=merge-duplicates,return=representation"},body:JSON.stringify(payload)});
      if(!r.ok) throw new Error("VARIANT_SAVE_FAILED");
      return json({ok:true,variant:(await r.json())[0]||null});
    }
    if(body.action==="archive-variant") {
      const id=String(body.id||"");
      if(!/^[0-9a-f-]{36}$/i.test(id)) return fail("معرّف اللون غير صحيح.");
      const r=await supabaseFetch(`product_color_variants?id=eq.${encodeURIComponent(id)}`,{method:"PATCH",headers:{Prefer:"return=minimal"},body:JSON.stringify({status:"archived"})});
      if(!r.ok) throw new Error("VARIANT_ARCHIVE_FAILED");
      return json({ok:true});
    }
    if(body.action==="adjust-loyalty") {
      const phone=String(body.phone||"").replace(/\D/g,"").slice(-15), points=Number(body.points), reason=String(body.reason||"").trim().slice(0,180);
      if(phone.length<8||!Number.isInteger(points)||points===0||Math.abs(points)>100000||!reason) return fail("بيانات تعديل النقاط غير صحيحة.");
      const c=await rows(`customers?select=id&phone=eq.${encodeURIComponent(phone)}&limit=1`);
      if(!c.length) return fail("لم يتم العثور على عميل بهذا الرقم.",404);
      let a=await rows(`loyalty_accounts?select=*&customer_id=eq.${c[0].id}&limit=1`);
      if(!a.length) {
        const created=await supabaseFetch("loyalty_accounts",{method:"POST",headers:{Prefer:"return=representation"},body:JSON.stringify({customer_id:c[0].id})});
        if(!created.ok) throw new Error("LOYALTY_CREATE_FAILED");
        a=await created.json();
      }
      const result=await supabaseRpc("lamsa_adjust_loyalty_points",{p_account_id:a[0].id,p_points:points,p_reason:reason,p_created_by:session.email});
      if(!result.ok) return fail("تعذر تعديل النقاط؛ تحقق من الرصيد والترحيل.",409);
      return json({ok:true,balance:await result.json()});
    }
    return fail("الإجراء غير معروف.");
  } catch(error) { if(String(error?.message||"").startsWith("INVALID_HOMEPAGE_")) return fail("تحقق من أسماء الأقسام وروابطها ومواعيد ظهورها."); return json({error:safeError(error)},500); }
}
