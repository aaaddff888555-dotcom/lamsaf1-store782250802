import { json } from "./_shared/supabase.mjs";
export default async request=>{
  if(request.method==="GET"){
    const publicKey=process.env.VAPID_PUBLIC_KEY||"";
    const enabled=Boolean(publicKey&&process.env.VAPID_PRIVATE_KEY&&process.env.VAPID_SUBJECT);
    return json({publicKey:enabled?publicKey:null,enabled});
  }
  if(request.method==="POST")return json({error:"لأمان العميل، لا يمكن الاشتراك العام. افتح رابط متابعة طلبك لتفعيل إشعارات هذا الطلب فقط."},410);
  return json({error:"الطريقة غير مدعومة."},405,{allow:"GET, POST"});
};
