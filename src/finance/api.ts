import {createClient} from '@supabase/supabase-js-finance';
import type {Snapshot} from './model';
// This is the public project URL and publishable browser key, never a database password or service-role key.
// The dedicated project avoids the legacy marketplace database entirely.
const url=import.meta.env.VITE_FINANCE_SUPABASE_URL||'https://epatonritlvwlgsmacin.supabase.co';
const key=import.meta.env.VITE_FINANCE_SUPABASE_ANON_KEY||'sb_publishable_YTd6HKog1jcbkxpSYtu_-Q_4yr_OC4D';
let publicClient=false;
try{
 if(key?.startsWith('sb_publishable_'))publicClient=true;
 else if(key){const part=key.split('.')[1];publicClient=JSON.parse(atob(part.replace(/-/g,'+').replace(/_/g,'/'))).role==='anon';}
}catch{/* reject unknown keys */}
export const financeClient=url&&key&&publicClient?createClient(url,key,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true,storageKey:'rentkenya.finance.auth'}}):null;
export async function loadSnapshot():Promise<Snapshot>{
 if(!financeClient)throw Error('Finance database configuration is missing.');
 const {data,error}=await financeClient.rpc('rk_snapshot');
 if(error)throw Error(error.code==='PGRST202'?'RentKenya Finance database migration must be installed before use.':error.message);
 return data as Snapshot;
}
export async function mutate(action:string,payload:Record<string,unknown>){
 if(!financeClient)throw Error('Finance database configuration is missing.');
 const {data,error}=await financeClient.rpc('rk_mutate',{p_action:action,p_payload:payload});
 if(error)throw Error(error.message);
 return data as Record<string,unknown>;
}
