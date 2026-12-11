import { verifySession, hasPermission } from "./_shared/auth.mjs";
import { supabaseRpc, supabaseFetch, json, safeError } from "./_shared/supabase.mjs";
export default async (request) => {
  if (request.method !== "GET") return json({ error: "الطريقة غير مدعومة." }, 405);
  try {
    const session = await verifySession(request);
    if (!session) return json({ error: "يلزم تسجيل الدخول إلى لوحة الإدارة." }, 401);
    if (!hasPermission(session, "dashboard.view")) return json({ error: "ليس لديك صلاحية عرض لوحة المؤشرات." }, 403);
    const response = await supabaseRpc("lamsa_admin_dashboard", {});
    if (!response.ok) throw new Error("DASHBOARD_READ_FAILED");
    const stats = await response.json();
    const eventsResponse = await supabaseFetch("customer_analytics_events?select=event_name,product_id,created_at,metadata&created_at=gte." + encodeURIComponent(new Date(Date.now()-30*86400000).toISOString()) + "&order=created_at.desc&limit=10000");
    if (eventsResponse.ok) {
      const events = await eventsResponse.json();
      const count = name => events.filter(event => event.event_name === name).length;
      const visitorIds = new Set(events.filter(event=>event.event_name==="page_view").map(event=>event.metadata?.visitor_id).filter(Boolean));
      const buyers = new Set(events.filter(event=>event.event_name==="checkout_complete").map(event=>event.metadata?.visitor_id).filter(Boolean));
      const views = visitorIds.size || count("page_view");
      const purchases = buyers.size || count("checkout_complete");
      const topProducts = new Map(), variantViews = new Map(), searchTerms = new Map(), cartProducts = new Map();
      for (const event of events) {
        if(event.event_name==="product_view" && event.product_id){topProducts.set(event.product_id,(topProducts.get(event.product_id)||0)+1);const k=`${event.product_id}:${event.variant_id||""}`;variantViews.set(k,(variantViews.get(k)||0)+1);}
        if(event.event_name==="search" && event.metadata?.search_term){const term=String(event.metadata.search_term).slice(0,100);searchTerms.set(term,(searchTerms.get(term)||0)+1);}
        if(event.event_name==="add_to_cart")for(const item of event.metadata?.cart||[]){const k=String(item.product_id||"");if(k)cartProducts.set(k,(cartProducts.get(k)||0)+Number(item.quantity||1));}
      }
      stats.analytics = {
        source:"customer_analytics_events · آخر 30 يوماً",periodDays:30, visitors:views, productViews:count("product_view"),
        addToCart:count("add_to_cart"), abandonedCarts:count("cart_abandoned"), checkoutStarts:count("checkout_start"),
        completedCheckouts:purchases, conversionRate:views?Number((purchases/views*100).toFixed(2)):0,
        recentAbandonedCarts:events.filter(event=>event.event_name==="cart_abandoned").slice(0,10).map(event=>({
          createdAt:event.created_at,cart:event.metadata?.cart||[],cartValue:Number(event.metadata?.cart_value||0),cartCount:Number(event.metadata?.cart_count||0)
        })),
        topViewedProducts:[...topProducts.entries()].sort((a,b)=>b[1]-a[1]).slice(0,10).map(([productId,views])=>({productId,views})),
        topCartProducts:[...cartProducts.entries()].sort((a,b)=>b[1]-a[1]).slice(0,10).map(([productId,addedQuantity])=>({productId,addedQuantity})),
        topSearchTerms:[...searchTerms.entries()].sort((a,b)=>b[1]-a[1]).slice(0,20).map(([term,count])=>({term,count})),
        topViewedVariants:[...variantViews.entries()].sort((a,b)=>b[1]-a[1]).slice(0,20).map(([key,views])=>{const [productId,variantId]=key.split(":");return {productId,variantId:variantId||null,views};})
      };
    }
    // Sales ranking uses only delivered order items, not cart events or unconfirmed orders.
    const deliveredOrders=await supabaseFetch("orders?select=id&status=eq.%D8%AA%D9%85%20%D8%A7%D9%84%D8%AA%D8%B3%D9%84%D9%8A%D9%85&order=delivered_at.desc&limit=5000");
    if(deliveredOrders.ok){
      const ids=(await deliveredOrders.json()).map(x=>x.id).filter(Boolean);
      if(ids.length){
        const itemRows=await supabaseFetch(`order_items?select=product_id,product_name,color,quantity,line_total,unit_price,order_id&order_id=in.(${ids.map(encodeURIComponent).join(",")})&limit=10000`);
        if(itemRows.ok){const grouped=new Map();for(const item of await itemRows.json()){const key=`${item.product_id}:${item.color||""}`;const row=grouped.get(key)||{productId:item.product_id,color:item.color||"",name:item.product_name,units:0,revenue:0};row.units+=Number(item.quantity||0);row.revenue+=Number(item.line_total||0);grouped.set(key,row);}stats.analytics={...(stats.analytics||{}),topSellingProducts:[...grouped.values()].sort((a,b)=>b.units-a.units).slice(0,20),salesSource:"الطلبات المسلّمة فقط"};}
      }
    }
    return json({ stats });
  } catch (error) {
    console.error("dashboard", error?.message || "unknown error");
    return json({ error: safeError(error) }, 503);
  }
};
