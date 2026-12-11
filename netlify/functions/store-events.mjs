import { supabaseFetch, json } from "./_shared/supabase.mjs";
const allowed=new Set(["page_view","product_view","add_to_cart","cart_abandoned","checkout_start","checkout_complete","search","wishlist_add"]);
const clean=(v,n=120)=>String(v??"").replace(/[<>\u0000-\u001f]/g,"").trim().slice(0,n);
const uuid=v=>typeof v==="string"&&/^[0-9a-f-]{36}$/i.test(v)?v:null;
const num=(v,min,max)=>Math.max(min,Math.min(max,Number(v)||0));
export default async request=>{
  if(request.method!=="POST")return json({error:"الطريقة غير مدعومة."},405,{allow:"POST"});
  try{
    const body=await request.json(),eventName=clean(body?.event_name,40);
    if(!allowed.has(eventName))return json({error:"نوع الحدث غير مدعوم."},400);
    const raw=body?.metadata&&typeof body.metadata==="object"?body.metadata:{};
    const visitorId=uuid(raw.visitor_id), productId=clean(body?.product_id,80), variantId=uuid(body?.variant_id||raw.variant_id);
    const consent=raw.analytics_consent===true;
    if(!consent && eventName!=="checkout_complete")return json({ok:true,stored:false,reason:"consent_required"},202);
    const metadata={};
    if(consent&&visitorId)metadata.visitor_id=visitorId;
    if(eventName==="page_view"){
      metadata.path=clean(raw.path,180);
      if(consent)metadata.referrer=clean(raw.referrer,300);
    }
    if(eventName==="search"){
      if(!consent)return json({ok:true,stored:false,reason:"consent_required"},202);
      const term=clean(raw.search_term,100); if(term.length<2)return json({ok:true,stored:false},202);
      metadata.search_term=term; metadata.results_count=Math.round(num(raw.results_count,0,10000)); metadata.analytics_consent=true;
    }
    if(["cart_abandoned","add_to_cart"].includes(eventName)){
      const items=Array.isArray(raw.cart)?raw.cart.slice(0,30).map(x=>({product_id:clean(x?.id,80),quantity:Math.round(num(x?.qty,1,100)),product_name:clean(x?.name,120),item_number:clean(x?.item_number,60),unit_price:num(x?.unit_price,0,100000000)})).filter(x=>x.product_id):[];
      if(items.length){metadata.cart=items;metadata.cart_value=items.reduce((s,x)=>s+x.quantity*x.unit_price,0);}
      metadata.cart_count=Math.round(num(raw.cart_count,0,300));
      if(Number.isInteger(Number(raw.quantity)))metadata.quantity=Math.round(num(raw.quantity,1,100));
    }
    if(eventName==="checkout_complete"){
      metadata.order_number=clean(raw.order_number,24); metadata.total=num(raw.total,0,100000000);
    }
    if(eventName==="wishlist_add")metadata.favorite=true;
    const eventPayload={event_name:eventName,product_id:productId||null,variant_id:variantId,metadata};
    const saved=await supabaseFetch("customer_analytics_events",{method:"POST",headers:{Prefer:"return=minimal"},body:JSON.stringify(eventPayload)});
    if(!saved.ok){console.error("store-events",`HTTP_${saved.status}`);return json({ok:false,error:"تعذر تسجيل الحدث."},503);}
    const params=new URL(request.url).searchParams;
    const campaignCode=clean(params.get("utm_campaign")||raw.campaign_code,80);
    if(campaignCode && (consent||eventName==="checkout_complete")){
      const mapping={page_view:"landing_view",product_view:"product_view",add_to_cart:"add_to_cart",checkout_start:"checkout_start",checkout_complete:"order_completed"};
      const mapped=mapping[eventName];
      if(mapped){
        const attribution={campaign_code:campaignCode,event_name:mapped,product_id:productId||null,variant_id:variantId,source:clean(params.get("utm_source")||raw.utm_source,100),medium:clean(params.get("utm_medium")||raw.utm_medium,100)};
        const a=await supabaseFetch("campaign_attribution_events",{method:"POST",headers:{Prefer:"return=minimal"},body:JSON.stringify(attribution)});
        if(!a.ok)console.error("campaign-attribution",`HTTP_${a.status}`);
      }
    }
    return json({ok:true,stored:true},202);
  }catch(error){console.error("store-events",error?.message||"unknown");return json({ok:false,error:"تعذر تسجيل الحدث حالياً."},400);}
};
