import {createClient} from '@supabase/supabase-js-finance';
import type {Snapshot} from './model';
// This is the public project URL and publishable browser key, never a database password or service-role key.
// The dedicated project avoids the legacy marketplace database entirely.
const url=process.env.NEXT_PUBLIC_RENTKENYA_SUPABASE_URL||'https://epatonritlvwlgsmacin.supabase.co';
const key=process.env.NEXT_PUBLIC_RENTKENYA_SUPABASE_PUBLISHABLE_KEY||'sb_publishable_YTd6HKog1jcbkxpSYtu_-Q_4yr_OC4D';
let publicClient=false;
try{
 if(key?.startsWith('sb_publishable_'))publicClient=true;
 else if(key){const part=key.split('.')[1];publicClient=JSON.parse(atob(part.replace(/-/g,'+').replace(/_/g,'/'))).role==='anon';}
}catch{/* reject unknown keys */}
export const financeClient=typeof window!=='undefined'&&url&&key&&publicClient?createClient(url,key,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true,storageKey:'rentkenya.finance.auth'}}):null;
export async function loadSnapshot():Promise<Snapshot>{
 if(!financeClient)throw Error('Finance database configuration is missing.');
 const {data,error}=await financeClient.rpc('rk_snapshot');
 if(error)throw Error(error.code==='PGRST202'?'RentKenya Finance database migration must be installed before use.':error.message);
 const snapshot=data as Snapshot;
 // Unit labels are human identifiers: A2 must precede A10, including in lease and maintenance selectors.
 const labelOrder=new Intl.Collator('en-KE',{numeric:true,sensitivity:'base'});
 return {...snapshot,units:[...snapshot.units].sort((a,b)=>labelOrder.compare(a.label,b.label)||a.label.localeCompare(b.label,'en-KE')||a.id.localeCompare(b.id))};
}
export async function mutate(action:string,payload:Record<string,unknown>){
 if(!financeClient)throw Error('Finance database configuration is missing.');
 const {data,error}=action==='units_bulk'?await financeClient.rpc('rk_units_bulk',{p_property:payload.property_id,p_units:payload.units}):await financeClient.rpc('rk_mutate',{p_action:action,p_payload:payload});
 if(error)throw Error(error.message);
 return data as Record<string,unknown>;
}

export type Account = {role:'admin'|'landlord';status:'approved'|'pending'|'suspended'};
export type AdminLandlord={owner_id:string;email:string;status:'pending'|'approved'|'suspended';created_at:string;updated_at:string;properties:number;units:number};
export type AdminAudit={id:string;created_at:string;landlord_email:string;old_status:string;new_status:string;reason:string};
export type AdminSnapshot={counts:{landlords:number;approved:number;pending:number;suspended:number;properties:number;units:number;active_leases:number};landlords:AdminLandlord[];audit:AdminAudit[]};
async function platformRpc<T>(name:string,args?:Record<string,unknown>):Promise<T>{
 if(!financeClient)throw Error('RentKenya database setup required.');
 const {data,error}=await financeClient.rpc(name,args);
 if(error)throw Error(error.message);
 return data as T;
}
export const loadAccount=()=>platformRpc<Account>('rk_account');
export const loadAdmin=()=>platformRpc<AdminSnapshot>('rk_admin_snapshot');
export const setAdminStatus=(id:string,status:string,reason:string)=>platformRpc<{status:string;changed:boolean}>('rk_admin_status',{p_owner:id,p_status:status,p_reason:reason});
