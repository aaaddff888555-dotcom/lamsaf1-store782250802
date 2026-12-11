import { supabaseFetch, json } from "./_shared/supabase.mjs";
export default async function handler(request){
  if(request.method!=="GET") return json({error:"Method not allowed"},405);
  try{
    const r=await supabaseFetch("homepage_settings?select=setting_key,setting_value&order=setting_key");
    if(!r.ok) return json({settings:{}});
    const allowed=new Set(["hero","announcement","sections","theme","footer"]);
    const settings={};for(const row of await r.json())if(allowed.has(row.setting_key))settings[row.setting_key]=row.setting_value;
    return json({settings});
  }catch{return json({settings:{}});}
}
