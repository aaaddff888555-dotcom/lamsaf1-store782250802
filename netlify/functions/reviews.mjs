import { createHash } from "node:crypto";
import { supabaseFetch, json, safeError } from "./_shared/supabase.mjs";
const clean=(v,n=160)=>String(v??"").trim().slice(0,n);
const phoneDigits=v=>String(v??"").replace(/\D/g,"").slice(-15);
export default async request=>{
  if(request.method==="GET"){
    try{
      const u=new URL(request.url), product=clean(u.searchParams.get("product_id"),80), variant=clean(u.searchParams.get("variant_id"),36);
      if(!product)return json({error:"حدد المنتج لعرض تقييماته."},400);
      const path=`public_product_review_summary?select=product_id,variant_id,review_count,average_product_rating,average_quality_rating,average_delivery_rating,average_experience_rating&product_id=eq.${encodeURIComponent(product)}${variant?`&variant_id=eq.${encodeURIComponent(variant)}`:""}`;
      const summary=await supabaseFetch(path); if(!summary.ok)throw new Error("REVIEW_SUMMARY_READ_FAILED");
      const reviews=await supabaseFetch(`product_reviews?select=id,product_id,variant_id,color_name,product_rating,quality_rating,delivery_rating,experience_rating,review_text,created_at&product_id=eq.${encodeURIComponent(product)}&moderation_status=eq.approved${variant?`&variant_id=eq.${encodeURIComponent(variant)}`:""}&order=created_at.desc&limit=50`);
      if(!reviews.ok)throw new Error("REVIEW_LIST_READ_FAILED");
      return json({summary:(await summary.json())[0]||null,reviews:await reviews.json()});
    }catch(e){console.error("reviews:get",e?.message||"unknown");return json({error:safeError(e)},503);}
  }
  if(request.method!=="POST")return json({error:"الطريقة غير مدعومة."},405,{allow:"GET, POST"});
  try{
    const b=await request.json();
    if(b?.action==="report"){
      const reviewId=clean(b.review_id,36),reason=clean(b.reason,500);
      if(!/^[0-9a-f-]{36}$/i.test(reviewId)||reason.length<3)return json({error:"حدد التقييم وسبب البلاغ بصورة صحيحة."},400);
      const review=await supabaseFetch(`product_reviews?select=id&id=eq.${encodeURIComponent(reviewId)}&moderation_status=eq.approved&limit=1`);if(!review.ok)throw new Error("REVIEW_REPORT_LOOKUP_FAILED");if(!(await review.json()).length)return json({error:"التقييم غير موجود أو لم يعد منشوراً."},404);
      const ip=request.headers.get("x-nf-client-connection-ip")||"unknown",ua=clean(request.headers.get("user-agent"),180);
      const reporterHash=createHash("sha256").update(`${ip}|${ua}`).digest("hex");
      const report=await supabaseFetch("product_review_reports",{method:"POST",headers:{Prefer:"return=minimal"},body:JSON.stringify({review_id:reviewId,reason,reporter_hash:reporterHash})});
      if(report.status===409)return json({error:"سبق أن أرسلت بلاغاً عن هذا التقييم."},409);if(!report.ok)throw new Error("REVIEW_REPORT_CREATE_FAILED");return json({ok:true,message:"تم استلام البلاغ لمراجعته."},201);
    }
    const orderNumber=clean(b.order_number,24), phone=phoneDigits(b.phone), productId=clean(b.product_id,80), variantId=clean(b.variant_id,36);
    const ratings=[b.product_rating,b.quality_rating,b.delivery_rating,b.experience_rating].map(Number);
    if(!/^\d{4,16}$/.test(orderNumber)||phone.length<8||!productId||ratings.some(x=>!Number.isInteger(x)||x<1||x>5))return json({error:"تحقق من رقم الطلب ورقم الهاتف والتقييمات (من 1 إلى 5)."},400);
    const orders=await supabaseFetch(`orders?select=id,customer_id,status&order_number=eq.${encodeURIComponent(orderNumber)}&limit=1`); if(!orders.ok)throw new Error("REVIEW_ORDER_LOOKUP_FAILED");
    const order=(await orders.json())[0]; if(!order||order.status!=="تم التسليم")return json({error:"يمكن تقييم الطلبات التي تم تسليمها فقط."},403);
    const customers=await supabaseFetch(`customers?select=phone&id=eq.${encodeURIComponent(order.customer_id)}&limit=1`); if(!customers.ok)throw new Error("REVIEW_CUSTOMER_LOOKUP_FAILED");
    const customer=(await customers.json())[0]; if(!customer||phoneDigits(customer.phone)!==phone)return json({error:"رقم الهاتف لا يطابق بيانات الطلب."},403);
    const items=await supabaseFetch(`order_items?select=id,product_id,color&order_id=eq.${encodeURIComponent(order.id)}&product_id=eq.${encodeURIComponent(productId)}&limit=10`); if(!items.ok)throw new Error("REVIEW_ITEM_LOOKUP_FAILED");
    const item=(await items.json())[0]; if(!item)return json({error:"هذا المنتج غير موجود ضمن الطلب المحدد."},403);
    let verifiedVariant=null;
    if(variantId){
      const variants=await supabaseFetch(`product_color_variants?select=id,product_id,color_name&id=eq.${encodeURIComponent(variantId)}&product_id=eq.${encodeURIComponent(productId)}&limit=1`);
      if(!variants.ok)throw new Error("REVIEW_VARIANT_LOOKUP_FAILED"); verifiedVariant=(await variants.json())[0];
      if(!verifiedVariant||clean(verifiedVariant.color_name,80)!==clean(item.color,80))return json({error:"اللون المحدد لا يطابق اللون المسجل في الطلب."},409);
    }
    const payload={order_item_id:item.id,order_id:order.id,product_id:productId,variant_id:verifiedVariant?.id||null,color_name:clean(item.color,80),product_rating:ratings[0],quality_rating:ratings[1],delivery_rating:ratings[2],experience_rating:ratings[3],review_text:clean(b.review_text,1200),moderation_status:"pending",verified_purchase:true};
    const inserted=await supabaseFetch("product_reviews",{method:"POST",headers:{Prefer:"return=representation"},body:JSON.stringify(payload)});
    if(inserted.status===409)return json({error:"تم إرسال تقييم لهذا المنتج ضمن هذا الطلب من قبل."},409);
    if(!inserted.ok)throw new Error("REVIEW_CREATE_FAILED");
    return json({ok:true,status:"pending",message:"استلمنا تقييمك. سيظهر بعد مراجعته."},201);
  }catch(e){console.error("reviews:post",e?.message||"unknown");return json({error:safeError(e)},503);}
};
