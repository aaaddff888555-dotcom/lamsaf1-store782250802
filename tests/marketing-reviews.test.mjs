import test from "node:test";
import assert from "node:assert/strict";
import storeEvents from "../netlify/functions/store-events.mjs";
import reviews from "../netlify/functions/reviews.mjs";
const originalFetch=globalThis.fetch, originalEnv={...process.env};
test.afterEach(()=>{globalThis.fetch=originalFetch;for(const k of Object.keys(process.env))if(!(k in originalEnv))delete process.env[k];Object.assign(process.env,originalEnv);});

test("search analytics are not stored before explicit analytics consent",async()=>{
  process.env.SUPABASE_URL="https://test.supabase.co";process.env.SUPABASE_SERVICE_ROLE_KEY="test";let calls=0;globalThis.fetch=async()=>{calls++;return Response.json({});};
  const r=await storeEvents(new Request("https://lamsa.invalid/.netlify/functions/store-events",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({event_name:"search",metadata:{search_term:"قماش صيفي",analytics_consent:false}})}));
  const d=await r.json();assert.equal(r.status,202);assert.equal(d.stored,false);assert.equal(calls,0);
});

test("consented campaign search stores only bounded analytics metadata",async()=>{
  process.env.SUPABASE_URL="https://test.supabase.co";process.env.SUPABASE_SERVICE_ROLE_KEY="test";const calls=[];globalThis.fetch=async(url,options)=>{calls.push({url:String(url),body:JSON.parse(options.body)});return new Response(null,{status:201});};
  const r=await storeEvents(new Request("https://lamsa.invalid/.netlify/functions/store-events?utm_campaign=spring&utm_source=instagram&utm_medium=social",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({event_name:"search",metadata:{search_term:"قماش صيفي",analytics_consent:true,visitor_id:"00000000-0000-4000-8000-000000000001"}})}));
  assert.equal(r.status,202);assert.equal(calls.length,1);assert.equal(calls[0].body.metadata.search_term,"قماش صيفي");assert.equal(calls[0].body.metadata.analytics_consent,true);
});

test("review submission rejects undelivered orders without inserting a review",async()=>{
  process.env.SUPABASE_URL="https://test.supabase.co";process.env.SUPABASE_SERVICE_ROLE_KEY="test";let insertCalls=0;globalThis.fetch=async(url,options)=>{if(String(url).includes("/orders?"))return Response.json([{id:"00000000-0000-4000-8000-000000000001",customer_id:"00000000-0000-4000-8000-000000000002",status:"طلبات جديدة"}]);if(options?.method==="POST")insertCalls++;return Response.json([]);};
  const r=await reviews(new Request("https://lamsa.invalid/.netlify/functions/reviews",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({order_number:"1001",phone:"777123456",product_id:"LM-1",product_rating:5,quality_rating:5,delivery_rating:5,experience_rating:5})}));
  const d=await r.json();assert.equal(r.status,403);assert.match(d.error,/تم تسليمها فقط/);assert.equal(insertCalls,0);
});

test("review submission requires all four ratings within the allowed range",async()=>{
  let calls=0;globalThis.fetch=async()=>{calls++;return Response.json([]);};
  const r=await reviews(new Request("https://lamsa.invalid/.netlify/functions/reviews",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({order_number:"1001",phone:"777123456",product_id:"LM-1",product_rating:6,quality_rating:5,delivery_rating:5,experience_rating:5})}));
  assert.equal(r.status,400);assert.equal(calls,0);
});

test("server errors carry a safe reference without exposing technical details",async()=>{
  const {json}=await import("../netlify/functions/_shared/supabase.mjs");
  const response=json({error:"تعذر إكمال العملية."},503);const data=await response.json();
  assert.equal(response.status,503);assert.match(response.headers.get("x-error-reference"),/^[0-9a-f-]{36}$/i);assert.equal(data.error_reference,response.headers.get("x-error-reference"));assert.equal(data.error,"تعذر إكمال العملية.");
});

test("3.9.6 migration adds campaign management, review reports and notification delivery audit without destructive statements",async()=>{
  const {readFile}=await import("node:fs/promises");const sql=await readFile(new URL("../supabase/migrations/20261210123000_marketing_reviews_notifications_v2.sql",import.meta.url),"utf8");
  assert.match(sql,/create table if not exists public\.marketing_campaigns/i);assert.match(sql,/create table if not exists public\.notification_delivery_log/i);assert.match(sql,/create table if not exists public\.product_review_reports/i);assert.match(sql,/add column if not exists variant_id/i);assert.doesNotMatch(sql,/\bdrop\s+table\b|\btruncate\b|\bdelete\s+from\b/i);
});

test("verified review is stored as pending and bound to the delivered order item color",async()=>{
  process.env.SUPABASE_URL="https://test.supabase.co";process.env.SUPABASE_SERVICE_ROLE_KEY="test";let inserted=null;
  globalThis.fetch=async(url,options={})=>{
    const u=String(url);
    if(u.includes("/orders?"))return Response.json([{id:"00000000-0000-4000-8000-000000000001",customer_id:"00000000-0000-4000-8000-000000000002",status:"تم التسليم"}]);
    if(u.includes("/customers?"))return Response.json([{phone:"777123456"}]);
    if(u.includes("/order_items?"))return Response.json([{id:"00000000-0000-4000-8000-000000000003",product_id:"LM-RED",color:"أحمر"}]);
    if(u.includes("/product_reviews")&&options.method==="POST"){inserted=JSON.parse(options.body);return Response.json([inserted],{status:201});}
    throw new Error(`unexpected ${u}`);
  };
  const r=await reviews(new Request("https://lamsa.invalid/.netlify/functions/reviews",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({order_number:"1001",phone:"777123456",product_id:"LM-RED",product_rating:5,quality_rating:4,delivery_rating:5,experience_rating:5,review_text:"جودة ممتازة"})}));
  const data=await r.json();assert.equal(r.status,201);assert.equal(data.status,"pending");assert.equal(inserted.color_name,"أحمر");assert.equal(inserted.moderation_status,"pending");assert.equal(inserted.verified_purchase,true);
});
