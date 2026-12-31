import {parseMinor,money} from '../rent-ops/ledger';
export {parseMinor,money};
export type Property={id:string;name:string;location:string;property_type:string;address:string;description:string;monthly_waste_minor?:number;water_rate_minor?:number;waste_effective_month?:string|null};
export type Unit={id:string;property_id:string;label:string;asking_rent_minor:number;condition:'available'|'maintenance'};
export type Tenant={id:string;name:string;phone:string;email:string};
export type Lease={id:string;unit_id:string;tenant_id:string;start_date:string;end_date:string|null;rent_minor:number;due_day:number;first_month_policy?:'prorate'|'full';deposit_minor?:number;meter_opening_milli?:number|null};
export type Bill={id:string;lease_id:string;period:string;due_date:string;amount_minor:number;reference:string;voided_at:string|null;void_reason:string|null;charge_type?:ChargeType;charge_description?:string};
export const chargeKinds=[{id:'rent',label:'Rent'},{id:'security_deposit',label:'Refundable deposit'},{id:'water',label:'Water'},{id:'electricity',label:'Electricity'},{id:'service_charge',label:'Service charge'},{id:'parking',label:'Parking'},{id:'waste',label:'Waste collection'},{id:'other',label:'Other charge'}] as const;
export type ChargeType=typeof chargeKinds[number]['id'];
export const chargeType=(b:Bill):ChargeType=>b.charge_type||'rent';
export const chargeLabel=(b:Bill)=>chargeKinds.find(k=>k.id===chargeType(b))?.label||'Other charge';
export type Source={id:string;name:string;kind:string;provider:string;destination:string;instructions:string;active:boolean};
export const paymentKinds=[{id:"bank",label:"Bank account"},{id:"mpesa_paybill",label:"M-Pesa Paybill"},{id:"mpesa_till",label:"M-Pesa Till"},{id:"mobile_money",label:"Mobile money"},{id:"cash",label:"Cash / manual receipt"},{id:"other",label:"Other payment method"}];
export type Credit={id:string;source_id:string;external_id:string;booked_date:string;reference:string;amount_minor:number;reversed_at:string|null;reversal_reason:string|null};
export type Allocation={id:string;receipt_id:string;bill_id:string;amount_minor:number};
export type Maintenance={id:string;unit_id:string;title:string;details:string;priority:string;status:string;created_at:string;resolved_at:string|null};
export type Audit={id:string;action:string;target_id:string|null;detail:Record<string,unknown>;created_at:string};
export type WaterReading={id:string;lease_id:string;period:string;previous_milli:number;current_milli:number;rate_minor:number;amount_minor:number;bill_id:string|null;voided_at:string|null;void_reason:string|null};
export type DepositRefund={id:string;lease_id:string;amount_minor:number;refunded_on:string;method:string;reference:string;notes:string;created_at:string;voided_at:string|null;void_reason:string|null};
export type Snapshot={properties:Property[];units:Unit[];tenants:Tenant[];leases:Lease[];bills:Bill[];sources:Source[];receipts:Credit[];allocations:Allocation[];maintenance:Maintenance[];audit:Audit[];water_readings?:WaterReading[];deposit_refunds?:DepositRefund[]};
export type BankRow={external_id:string;date:string;reference:string;amount_minor:number};
export function today(){
 const parts=new Intl.DateTimeFormat('en-GB',{timeZone:'Africa/Nairobi',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts();
 const by=Object.fromEntries(parts.map(p=>[p.type,p.value]));return by.year+'-'+by.month+'-'+by.day;
}
export function activeLease(l:Lease,on=today()){return l.start_date<=on&&(!l.end_date||l.end_date>=on);}
export function availableUnits(s:Snapshot,start:string,end:string){
 if(!start||(end&&end<start))return [];
 const last=end||'9999-12-31';
 return s.units.filter(u=>u.condition==='available'&&!s.leases.some(l=>l.unit_id===u.id&&l.start_date<=last&&(!l.end_date||l.end_date>=start)));
}
export function unitLabel(s:Snapshot,id:string){const u=s.units.find(u=>u.id===id);return u?(s.properties.find(p=>p.id===u.property_id)?.name||'Property')+' / '+u.label:'Unit unavailable';}
export function billName(s:Snapshot,b:Bill){const l=s.leases.find(l=>l.id===b.lease_id);return l?{tenant:s.tenants.find(t=>t.id===l.tenant_id)?.name||'Tenant unavailable',unit:unitLabel(s,l.unit_id),tenantId:l.tenant_id}:{tenant:'Tenant unavailable',unit:'Unit unavailable',tenantId:''};}
export const paid=(s:Snapshot,id:string)=>s.allocations.filter(a=>a.bill_id===id&&s.receipts.some(r=>r.id===a.receipt_id&&!r.reversed_at)).reduce((n,a)=>n+a.amount_minor,0);
export const outstanding=(s:Snapshot,b:Bill)=>b.voided_at?0:Math.max(0,b.amount_minor-paid(s,b.id));
export const remaining=(s:Snapshot,r:Credit)=>r.reversed_at?0:r.amount_minor-s.allocations.filter(a=>a.receipt_id===r.id).reduce((n,a)=>n+a.amount_minor,0);
export function totals(s:Snapshot,period:string){
 const bills=s.bills.filter(b=>!b.voided_at&&b.period===period&&chargeType(b)==='rent');
 const other=s.bills.filter(b=>!b.voided_at&&b.period===period&&chargeType(b)!=='rent'&&chargeType(b)!=='security_deposit');
 const deposits=s.bills.filter(b=>!b.voided_at&&b.period===period&&chargeType(b)==='security_deposit');
 const sum=(items:Bill[])=>({billed:items.reduce((n,b)=>n+b.amount_minor,0),collected:items.reduce((n,b)=>n+paid(s,b.id),0),due:items.reduce((n,b)=>n+outstanding(s,b),0)});
 const expected=bills.reduce((n,b)=>n+b.amount_minor,0);
 const collected=bills.reduce((n,b)=>n+paid(s,b.id),0);
 return {expected,collected,due:expected-collected,other:sum(other),deposits:sum(deposits),overdue:s.bills.filter(b=>!b.voided_at&&chargeType(b)==='rent'&&b.due_date<today()).reduce((n,b)=>n+outstanding(s,b),0),unallocated:s.receipts.reduce((n,r)=>n+remaining(s,r),0),paid:bills.filter(b=>outstanding(s,b)===0).length,total:bills.length};
}
export function eligible(s:Snapshot,r:Credit){
 const alloc=s.allocations.find(a=>a.receipt_id===r.id);
 const linked=s.bills.find(b=>b.id===alloc?.bill_id)||s.bills.find(b=>b.reference===r.reference);
 const tenant=linked?billName(s,linked).tenantId:null;
 return s.bills.filter(b=>!b.voided_at&&outstanding(s,b)>0&&(!tenant||billName(s,b).tenantId===tenant));
}
export function billStatus(s:Snapshot,b:Bill,asOf=today()){
 if(b.voided_at)return 'Voided';
 if(outstanding(s,b)===0)return 'Paid';
 const partial=paid(s,b.id)>0,late=b.due_date<asOf;
 return late?(partial?'Partial overdue':'Overdue'):(partial?'Partial':'Due');
}
export function depositBalance(s:Snapshot,leaseId:string){
 const bills=s.bills.filter(b=>b.lease_id===leaseId&&chargeType(b)==='security_deposit'&&!b.voided_at);
 const billed=bills.reduce((n,b)=>n+b.amount_minor,0),received=bills.reduce((n,b)=>n+paid(s,b.id),0);
 const refunded=(s.deposit_refunds??[]).filter(r=>r.lease_id===leaseId&&!r.voided_at).reduce((n,r)=>n+r.amount_minor,0);
 return {billed,received,refunded,held:received-refunded,due:billed-received};
}
export function receiptTenantId(s:Snapshot,r:Credit):string|null{
 const ids=new Set<string>();
 const links=s.allocations.filter(a=>a.receipt_id===r.id).map(a=>s.bills.find(b=>b.id===a.bill_id));
 const reference=r.reference?s.bills.find(b=>b.reference===r.reference):undefined;
 if(reference)links.push(reference);
 for(const b of links){if(!b)return null;const l=s.leases.find(l=>l.id===b.lease_id);if(!l?.tenant_id)return null;ids.add(l.tenant_id);}
 return ids.size===1?[...ids][0]:null;
}
export function tenantReceiptHistory(s:Snapshot,tenant:string){
 return s.receipts.filter(r=>receiptTenantId(s,r)===tenant).map(r=>{
  const historical=s.allocations.filter(a=>a.receipt_id===r.id).reduce((n,a)=>n+a.amount_minor,0);
  return {...r,source_name:s.sources.find(x=>x.id===r.source_id)?.name||'Unknown method',allocated_minor:r.reversed_at?0:historical,historical_allocated_minor:historical,unallocated_minor:remaining(s,r),status:r.reversed_at?'Reversed':historical===r.amount_minor?'Allocated':historical>0?'Partially allocated':'Unallocated'};
 }).sort((a,b)=>b.booked_date.localeCompare(a.booked_date)||a.id.localeCompare(b.id));
}
const csvCell=(v:unknown)=>'"'+String(v??'').replace(/^(\s*[=+\-@]|[\t\r\n])/,m=>"'"+m).replace(/"/g,'""')+'"';
const csvMoney=(n:number)=>(n/100).toFixed(2);
export function tenantReceiptCSV(s:Snapshot,tenant:string){
 return [['payment_date','source','transaction_id','bill_reference','received_kes','active_allocation_kes','remaining_credit_kes','historical_allocation_kes','status','reversed_at','reversal_reason'],...tenantReceiptHistory(s,tenant).map(r=>[r.booked_date,r.source_name,r.external_id,r.reference,csvMoney(r.amount_minor),csvMoney(r.allocated_minor),csvMoney(r.unallocated_minor),csvMoney(r.historical_allocated_minor),r.status,r.reversed_at,r.reversal_reason])].map(row=>row.map(csvCell).join(',')).join('\r\n');
}
export function tenantRefundHistory(s:Snapshot,tenant:string){return (s.deposit_refunds??[]).filter(r=>s.leases.some(l=>l.id===r.lease_id&&l.tenant_id===tenant));}
export function tenantRefundCSV(s:Snapshot,tenant:string){
 return [['refund_date','unit','method','reference','refunded_kes','status','notes','void_reason'],...tenantRefundHistory(s,tenant).map(r=>[r.refunded_on,unitLabel(s,s.leases.find(l=>l.id===r.lease_id)?.unit_id??''),r.method,r.reference,csvMoney(r.amount_minor),r.voided_at?'Voided':'Recorded',r.notes,r.void_reason])].map(row=>row.map(csvCell).join(',')).join('\r\n');
}
function csvRows(input:string){
 if(input.length>100000)throw Error('CSV must be below 100 kB.');
 const rows:string[][]=[];let row:string[]=[],cell='',quoted=false,closed=false;
 const push=()=>{row.push(cell);cell='';closed=false;};
 const line=()=>{push();rows.push(row);row=[];};
 const text=input.replace(/^\uFEFF/,'').replace(/\r\n/g,'\n').replace(/\r/g,'\n');
 for(let i=0;i<text.length;i++){
  const c=text[i];
  if(quoted){if(c==='"'){if(text[i+1]==='"'){cell+='"';i++;}else{quoted=false;closed=true;}}else cell+=c;}
  else if(c===',')push();else if(c==='\n')line();else if(c==='"'&&!cell&&!closed)quoted=true;else if(c==='"'||closed)throw Error('Malformed CSV quoting.');else cell+=c;
 }
 if(quoted)throw Error('Unclosed CSV quote.');
 if(row.length||cell||closed)line();
 return rows.filter(r=>r.some(v=>v.trim()));
}
export function parseBankCsv(text:string):BankRow[]{
 const rows=csvRows(text);
 if(rows[0]?.map(x=>x.trim().toLowerCase()).join(',')!=='transaction_id,date,reference,amount')throw Error('Use the columns transaction_id,date,reference,amount in that order.');
 if(rows.length<2||rows.length>501)throw Error('Supply 1–500 settled KES credits.');
 return rows.slice(1).map((r,i)=>{
  try{
   if(r.length!==4)throw Error('Expected exactly 4 columns.');
   const external_id=r[0].trim(),date=r[1].trim(),reference=r[2].trim().toUpperCase();
   if(!external_id||external_id.length>100||reference.length>120)throw Error('Invalid ID or reference.');
   const d=new Date(date+'T00:00:00Z');
   if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||isNaN(d.getTime())||d.toISOString().slice(0,10)!==date||date>today())throw Error('Invalid or future booking date.');
   return {external_id,date,reference,amount_minor:parseMinor(r[3])};
  }catch(e){throw Error('Row '+(i+2)+': '+(e instanceof Error?e.message:'Invalid row'));}
 });
}
export type Preview={row:BankRow;status:'Matched'|'Partial'|'Overpayment'|'Unallocated'|'Duplicate'|'Conflict';allocated:number;billId:string|null};
export function preview(s:Snapshot,source:string,rows:BankRow[]):Preview[]{
 const previous=new Map(s.receipts.filter(r=>r.source_id===source).map(r=>[r.external_id,{date:r.booked_date,reference:r.reference,amount_minor:r.amount_minor}]));
 const conflict=new Set<string>(),batch=new Map<string,BankRow>();
 const equal=(a:Pick<BankRow,'date'|'reference'|'amount_minor'>,b:BankRow)=>a.date===b.date&&a.reference===b.reference&&a.amount_minor===b.amount_minor;
 for(const row of rows){const old=batch.get(row.external_id);if(old&&!equal(old,row))conflict.add(row.external_id);else batch.set(row.external_id,row);}
 const left=new Map(s.bills.filter(b=>!b.voided_at).map(b=>[b.id,outstanding(s,b)]));
 return rows.map(row=>{
  const old=previous.get(row.external_id);
  if(conflict.has(row.external_id)||old&&!equal(old,row))return {row,status:'Conflict',allocated:0,billId:null};
  if(old)return {row,status:'Duplicate',allocated:0,billId:null};
  previous.set(row.external_id,row);
  const bill=s.bills.find(b=>!b.voided_at&&b.reference===row.reference);
  const before=bill?left.get(bill.id)||0:0;
  const allocated=Math.min(before,row.amount_minor);
  if(bill)left.set(bill.id,before-allocated);
  return {row,status:!bill?'Unallocated':row.amount_minor>before?'Overpayment':allocated===before?'Matched':'Partial',allocated,billId:bill?.id??null};
 });
}
export function statement(s:Snapshot,tenant:string){
 const bills=s.bills.filter(b=>billName(s,b).tenantId===tenant);
 const cell=csvCell;
 const dec=(v:number)=>(v/100).toFixed(2);
 return [['billing_month','unit','bill_reference','charge_type','description','due_date','billed_kes','allocated_kes','balance_kes','status'],...bills.map(b=>[b.period.slice(0,7),billName(s,b).unit,b.reference,chargeLabel(b),b.charge_description||'',b.due_date,dec(b.amount_minor),dec(paid(s,b.id)),dec(outstanding(s,b)),billStatus(s,b)])].map(row=>row.map(cell).join(',')).join('\r\n');
}
