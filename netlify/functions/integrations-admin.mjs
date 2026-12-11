import {verifySession,hasPermission} from "./_shared/auth.mjs";
import {supabaseFetch,json,safeError} from "./_shared/supabase.mjs";
import {writeAuditLog} from "./_shared/audit.mjs";
const services=[
 {key:"netlify",name:"Netlify",url:"https://app.netlify.com/",vars:[],note:"الاستضافة والوظائف. استهلاك الخطة الفعلي يُراجع من لوحة Netlify."},
 {key:"supabase",name:"Supabase",url:"https://supabase.com/dashboard",vars:["SUPABASE_URL","SUPABASE_SERVICE_ROLE_KEY"],note:"اتصال قاعدة البيانات. سجل أحداث المشروع ليس إجمالي الحصة."},
 {key:"imagekit",name:"ImageKit",url:"https://imagekit.io/dashboard",vars:["IMAGEKIT_PUBLIC_KEY","IMAGEKIT_PRIVATE_KEY","IMAGEKIT_URL_ENDPOINT"],note:"الرفع متاح عند اكتمال الإعداد. التخزين والتحويلات الفعلية من لوحة ImageKit."},
 {key:"github",name:"GitHub",url:"https://github.com/",vars:[],note:"مستودع المشروع والنشر. لا يوجد ربط API موثق لقراءة دقائق الاستخدام."},
 {key:"cloudflare",name:"Cloudflare",url:"https://dash.cloudflare.com/",vars:[],note:"DNS/CDN/SSL إذا تم إعدادها لدى مزود النطاق."},
 {key:"monitoring",name:"مراقبة التوفر",url:"https://uptimerobot.com/",vars:[],note:"لا يوجد تكامل مراقبة خارجي مفعّل تلقائياً."}
];
export default async function handler(request){
 if(request.method!=="GET"&&request.method!=="POST")return json({error:"الطريقة غير مدعومة."},405);
 const session=await verifySession(request);if(!session||!hasPermission(session,"owner"))return json({error:"يلزم تسجيل دخول المالك."},401);
 try{
  if(request.method==="POST"){
   const body=await request.json().catch(()=>({}));const rows=Array.isArray(body.budgets)?body.budgets:[];
   if(!rows.length||rows.length>20)return json({error:"لا توجد حدود صالحة للحفظ."},400);
   const allowed=new Set(services.map(x=>x.key));
   for(const item of rows){const key=String(item.service_key||"");const limit=item.monthly_limit===null||item.monthly_limit===""?null:Number(item.monthly_limit);const warning=Number(item.warning_percent||80);if(!allowed.has(key)||(limit!==null&&(!Number.isFinite(limit)||limit<0))||!Number.isInteger(warning)||warning<1||warning>100)return json({error:"تحقق من حدود الاستهلاك ونسبة التنبيه."},400);const response=await supabaseFetch("free_tier_budget_settings?on_conflict=service_key",{method:"POST",headers:{Prefer:"resolution=merge-duplicates,return=minimal"},body:JSON.stringify({service_key:key,monthly_limit:limit,unit_label:String(item.unit_label||"").slice(0,40),warning_percent:warning,updated_at:new Date().toISOString(),updated_by:session.email})});if(!response.ok)throw new Error("BUDGET_SAVE_FAILED");}
   await writeAuditLog(session,"update","free_tier_budget_settings","all",{count:rows.length});return json({ok:true});
  }
  const [budgetRes,usageRes,dbCheck]=await Promise.all([
   supabaseFetch("free_tier_budget_settings?select=service_key,monthly_limit,unit_label,warning_percent,notes&order=service_key"),
   supabaseFetch("feature_usage_daily?select=feature_key,usage_date,usage_count,usage_units&order=usage_date.desc&limit=500"),
   supabaseFetch("categories?select=id&limit=1")
  ]);
  if(!budgetRes.ok)throw new Error("BUDGET_SETTINGS_NOT_READY");
  const budgets=await budgetRes.json();const usage=usageRes.ok?await usageRes.json():[];
  const usageMap=new Map();for(const row of usage){const item=usageMap.get(row.feature_key)||{feature_key:row.feature_key,usage_count:0,usage_units:0,days:0};item.usage_count+=Number(row.usage_count||0);item.usage_units+=Number(row.usage_units||0);item.days++;usageMap.set(row.feature_key,item);}
  const configured=key=>({supabase:!!(process.env.SUPABASE_URL&&process.env.SUPABASE_SERVICE_ROLE_KEY),imagekit:!!(process.env.IMAGEKIT_PUBLIC_KEY&&process.env.IMAGEKIT_PRIVATE_KEY&&process.env.IMAGEKIT_URL_ENDPOINT)}[key]??null);
  const result=services.map(s=>({key:s.key,name:s.name,url:s.url,note:s.note,configured:configured(s.key),connection:s.key==="supabase"?(dbCheck.ok?"connected":"error"):s.key==="imagekit"?(configured("imagekit")?"credentials_present":"not_configured"):"not_verified",budget:budgets.find(b=>b.service_key===s.key)||null,usage:usage.filter(x=>x.feature_key.startsWith(s.key)).slice(0,60)}));
  return json({services:result,internalUsage:[...usageMap.values()].sort((a,b)=>b.usage_count-a.usage_count),usageTracking:{source:"feature_usage_daily",period:"آخر السجلات المتاحة حتى 500 يوم/ميزة",note:"هذه عدادات داخلية لما يسجله التطبيق فقط، وليست قياساً كاملاً لاستهلاك مزود الخدمة أو حدود خطته."},database:{connected:dbCheck.ok}});
 }catch(e){console.error("integrations-admin",e?.message||"unknown");return json({error:safeError(e)},503);}
}
