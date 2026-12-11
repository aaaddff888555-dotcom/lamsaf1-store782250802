import { randomUUID } from "node:crypto";
import { verifySession, hasPermission } from "./_shared/auth.mjs";
import { writeAuditLog } from "./_shared/audit.mjs";
import { supabaseFetch, supabaseRpc, json, safeError } from "./_shared/supabase.mjs";
const clean=(v,n=500)=>String(v??"").trim().slice(0,n);
const slugify=(v)=>String(v||"").normalize("NFKD").toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g,"-").replace(/^-|-$/g,"").slice(0,90)||`cat-${randomUUID()}`;
export default async function handler(request){
 try{
  const session=await verifySession(request);
  if(request.method==="GET"){
   const admin=!!session&&hasPermission(session,"products.manage");
   const fields="id,name,slug,sort_order,description,image_url,cover_image_url,parent_id,is_active,is_published,is_featured,display_mode,products_per_page,sort_mode,show_out_of_stock";
   const filter=admin?"": "&is_active=eq.true&is_published=eq.true";
   const r=await supabaseFetch(`categories?select=${fields}&order=sort_order.asc,name.asc${filter}`);
   if(!r.ok)throw new Error("CATEGORY_READ_FAILED");
   return json({categories:await r.json()});
  }
  if(!session)return json({error:"يلزم تسجيل دخول المالك لإدارة الأقسام."},401);
  if(!hasPermission(session,"products.manage"))return json({error:"ليس لديك صلاحية إدارة الأقسام."},403);
  if(request.method==="POST"){
   const b=await request.json().catch(()=>({}));
   if(b.action==="add"||b.action==="save"){
    const id=clean(b.id,50),name=clean(b.name,80),description=clean(b.description,1200),slug=slugify(b.slug||name);
    if(name.length<2)return json({error:"اكتب اسم القسم (حرفان على الأقل)."},400);
    const parentId=clean(b.parent_id,50)||null;
    if(parentId){if(parentId===id)return json({error:"لا يمكن جعل القسم تابعاً لنفسه."},400);const all=await supabaseFetch("categories?select=id,parent_id&limit=2000");if(!all.ok)return json({error:"تعذر التحقق من شجرة الأقسام."},503);const nodes=await all.json();const byId=new Map(nodes.map(x=>[x.id,x.parent_id]));let cursor=parentId,steps=0;while(cursor&&steps++<2000){if(cursor===id)return json({error:"هذا الاختيار ينشئ حلقة في الأقسام. اختر قسماً رئيسياً آخر."},400);cursor=byId.get(cursor)||null;}if(!byId.has(parentId))return json({error:"القسم الرئيسي المحدد غير موجود."},400);}
    const payload={name,slug,description,image_url:clean(b.image_url,1000),cover_image_url:clean(b.cover_image_url,1000),parent_id:parentId,is_active:b.is_active!==false,is_published:b.is_published!==false,is_featured:b.is_featured===true,sort_order:Number.isInteger(Number(b.sort_order))?Number(b.sort_order):99,display_mode:["grid","list","cards"].includes(b.display_mode)?b.display_mode:"grid",products_per_page:Math.max(6,Math.min(100,Number(b.products_per_page)||24)),sort_mode:["manual","price_asc","price_desc","newest","best_selling"].includes(b.sort_mode)?b.sort_mode:"manual",show_out_of_stock:b.show_out_of_stock===true,updated_at:new Date().toISOString()};
    const r=await supabaseFetch(id?`categories?id=eq.${encodeURIComponent(id)}`:"categories",{method:id?"PATCH":"POST",headers:{Prefer:"return=representation"},body:JSON.stringify(payload)});
    if(!r.ok)return json({error:"تعذر حفظ القسم. تحقق من عدم تكرار الاسم أو الرابط."},409);
    const category=(await r.json())[0];await writeAuditLog(session,id?"update":"create","category",category?.id||id,payload);return json({ok:true,category});
   }
   if(b.action==="rename"){
    const oldName=clean(b.old_name,80),name=clean(b.name,80);if(!oldName||name.length<2)return json({error:"اسم القسم غير صحيح."},400);
    const r=await supabaseRpc("rename_lamsa_category",{p_old_name:oldName,p_new_name:name});if(!r.ok)return json({error:"تعذر تعديل القسم؛ قد يكون الاسم مستخدماً."},409);await writeAuditLog(session,"rename","category",oldName,{name});return json({ok:true});
   }
   if(b.action==="state"){
    const id=clean(b.id,50);if(!id)return json({error:"القسم غير محدد."},400);
    const allowed={active:{is_active:true},inactive:{is_active:false},publish:{is_published:true},draft:{is_published:false},feature:{is_featured:true},unfeature:{is_featured:false}};const patch=allowed[b.state];if(!patch)return json({error:"حالة القسم غير معروفة."},400);
    const r=await supabaseFetch(`categories?id=eq.${encodeURIComponent(id)}`,{method:"PATCH",headers:{Prefer:"return=representation"},body:JSON.stringify({...patch,updated_at:new Date().toISOString()})});if(!r.ok)return json({error:"تعذر تحديث حالة القسم."},409);await writeAuditLog(session,"state_change","category",id,{state:b.state});return json({ok:true,category:(await r.json())[0]});
   }
   return json({error:"نوع العملية غير مدعوم."},400);
  }
  if(request.method==="DELETE"){
   const name=clean(new URL(request.url).searchParams.get("name"),80);if(!name)return json({error:"اسم القسم غير موجود."},400);
   const r=await supabaseRpc("delete_lamsa_category",{p_name:name});if(!r.ok)return json({error:"لا يمكن حذف القسم قبل نقل منتجاته إلى قسم آخر."},409);await writeAuditLog(session,"delete","category",name);return json({ok:true});
  }
  return json({error:"الطريقة غير مدعومة."},405,{allow:"GET, POST, DELETE"});
 }catch(e){console.error("categories",e?.message||"unknown");return json({error:safeError(e)},503);}
}
