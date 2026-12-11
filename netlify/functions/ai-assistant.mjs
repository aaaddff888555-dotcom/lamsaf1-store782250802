import { json } from "./_shared/supabase.mjs";
export default async request => json({error:"هذه الخدمة غير متاحة في متجر لمسة."},410);
