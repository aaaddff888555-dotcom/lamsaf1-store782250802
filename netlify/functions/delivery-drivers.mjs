import { verifySession, hasPermission } from "./_shared/auth.mjs";
import { writeAuditLog } from "./_shared/audit.mjs";
import { supabaseFetch, json, safeError } from "./_shared/supabase.mjs";

const clean=(v,n=120)=>String(v??"").trim().slice(0,n);
const phoneDigits=v=>String(v??"").replace(/\D/g,"");
export default async request=>{
  try{
    const session=await verifySession(request);
    if(!session)return json({error:"يلزم تسجيل الدخول إلى لوحة الإدارة."},401);
    if(!hasPermission(session,"orders.manage"))return json({error:"ليس لديك صلاحية إدارة المندوبين."},403);
    if(request.method==="GET"){
      const r=await supabaseFetch("delivery_drivers?select=id,full_name,phone,active,created_at&order=full_name.asc");
      if(!r.ok)throw new Error("DRIVERS_READ_FAILED");
      return json({drivers:await r.json()});
    }
    if(request.method==="POST"){
      const b=await request.json(), full_name=clean(b.full_name), phone=clean(b.phone,32);
      if(full_name.length<2||phoneDigits(phone).length<7||phoneDigits(phone).length>15)return json({error:"أدخل اسم المندوب ورقم هاتف صحيحًا."},400);
      const r=await supabaseFetch("delivery_drivers",{method:"POST",headers:{Prefer:"return=representation"},body:JSON.stringify({full_name,phone,active:true})});
      if(!r.ok)return json({error:r.status===409?"رقم المندوب مسجل بالفعل.":"تعذر حفظ المندوب."},r.status===409?409:503);
      const [driver]=await r.json(); await writeAuditLog(session,"create","delivery_driver",driver.id,{full_name,phone});
      return json({ok:true,driver},201);
    }
    if(request.method==="PATCH"){
      const b=await request.json(),id=clean(b.id,80);
      if(!id)return json({error:"معرف المندوب غير صحيح."},400);
      const patch={};
      if(b.full_name!==undefined){patch.full_name=clean(b.full_name);if(patch.full_name.length<2)return json({error:"اسم المندوب غير صحيح."},400);}
      if(b.phone!==undefined){patch.phone=clean(b.phone,32);if(phoneDigits(patch.phone).length<7||phoneDigits(patch.phone).length>15)return json({error:"رقم الهاتف غير صحيح."},400);}
      if(b.active!==undefined)patch.active=Boolean(b.active);
      patch.updated_at=new Date().toISOString();
      const r=await supabaseFetch(`delivery_drivers?id=eq.${encodeURIComponent(id)}`,{method:"PATCH",headers:{Prefer:"return=representation"},body:JSON.stringify(patch)});
      if(!r.ok)throw new Error("DRIVER_UPDATE_FAILED");
      const [driver]=await r.json();if(!driver)return json({error:"لم يتم العثور على المندوب."},404);
      await writeAuditLog(session,"update","delivery_driver",id,patch);return json({ok:true,driver});
    }
    return json({error:"الطريقة غير مدعومة."},405,{allow:"GET, POST, PATCH"});
  }catch(e){console.error("delivery-drivers",e?.message||"unknown");return json({error:safeError(e)},503);}
};
