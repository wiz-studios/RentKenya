'use client';
import {useState} from 'react';
import type {FormEvent} from 'react';
import {money,today,unitLabel,chargeType,paid} from './model';
import type {Snapshot,Lease} from './model';

export function parseMeter(value:string){
 const v=value.trim();
 if(!/^\d{1,9}(?:\.\d{1,3})?$/.test(v))throw Error('Enter a non-negative meter reading with up to three decimal places.');
 const [whole,fraction='']=v.split('.');
 return Number(whole)*1000+Number(fraction.padEnd(3,'0'));
}
const readingText=(milli:number)=>(milli/1000).toFixed(3);
const formatMeter=(milli:number)=>new Intl.NumberFormat('en-KE',{maximumFractionDigits:3}).format(milli/1000);
export type WaterPayload={lease_id:string;period:string;due_date:string;previous_milli:number;current_milli:number;expected_rate_minor:number};
type Draft={previous:string;current:string};
const emptyDraft:Draft={previous:'',current:''};
const dateMs=(d:string)=>Date.parse(d+'T00:00:00Z');
const unitOrder=new Intl.Collator('en-KE',{numeric:true,sensitivity:'base'});
function expectedRent(l:Lease,period:string,monthEnd:string){
 const first=l.start_date>period?l.start_date:period,last=l.end_date&&l.end_date<monthEnd?l.end_date:monthEnd;
 if(l.first_month_policy==='full'&&l.start_date>=period&&l.start_date<=monthEnd)return l.rent_minor;
 const days=(dateMs(last)-dateMs(first))/86400000+1,monthDays=(dateMs(monthEnd)-dateMs(period))/86400000+1;
 return Math.round(l.rent_minor*days/monthDays);
}
function estimateWater(previous:string,current:string,rate:number){
 if(!previous.trim()||!current.trim())return null;
 const usage=parseMeter(current)-parseMeter(previous);
 if(usage<0)throw Error('Current reading cannot be below previous reading.');
 // Exact integer arithmetic matches PostgreSQL's numeric rounding, even for large readings.
 const amount=Number((BigInt(usage)*BigInt(rate)+BigInt(500))/BigInt(1000));
 if(amount>1000000000)throw Error('Calculated water charge exceeds the permitted maximum.');
 return {usage,amount};
}

export default function WaterBilling({snapshot:s,period,busy,onIssue,onIssueMany,onVoid}:{snapshot:Snapshot;period:string;busy:boolean;onIssue:(p:WaterPayload)=>Promise<boolean>;onIssueMany:(p:WaterPayload[])=>Promise<boolean>;onVoid:(id:string,reason:string)=>Promise<boolean>}){
 const [drafts,setDrafts]=useState<Record<string,Draft>>({}),[due,setDue]=useState(''),[error,setError]=useState(''),[voidId,setVoidId]=useState(''),[voidReason,setVoidReason]=useState(''),[propertyFilter,setPropertyFilter]=useState('');
 const monthEnd=new Date(Date.UTC(Number(period.slice(0,4)),Number(period.slice(5,7)),0)).toISOString().slice(0,10);
 const readings=s.water_readings??[];
 const currentOrPast=period<=today().slice(0,7)+'-01';
 const allRows=s.leases.filter(l=>l.start_date<=monthEnd&&(!l.end_date||l.end_date>=period)).map(l=>{
  const unit=s.units.find(u=>u.id===l.unit_id),property=s.properties.find(p=>p.id===unit?.property_id);
  const name=s.tenants.find(t=>t.id===l.tenant_id)?.name??'Tenant unavailable',label=unitLabel(s,l.unit_id);
  const rate=property?.water_rate_minor??0;
  const history=readings.filter(r=>r.lease_id===l.id&&!r.voided_at).sort((a,b)=>b.period.localeCompare(a.period));
  const currentReading=history.find(r=>r.period===period);
  const later=history.some(r=>r.period>period);
  const expected=history.find(r=>r.period<period)?.current_milli??l.meter_opening_milli??null;
  const bills=s.bills.filter(b=>b.lease_id===l.id&&b.period===period);
  const active=bills.filter(b=>!b.voided_at);
  const rent=active.find(b=>chargeType(b)==='rent'),waste=active.find(b=>chargeType(b)==='waste'),water=active.filter(b=>chargeType(b)==='water');
  const wasteVoided=!waste&&bills.some(b=>chargeType(b)==='waste');
  const propertyWaste=!wasteVoided&&property?.waste_effective_month&&property.waste_effective_month<=period?property.monthly_waste_minor??0:0;
  const rentAmount=rent?.amount_minor??expectedRent(l,period,monthEnd),wasteAmount=waste?.amount_minor??propertyWaste;
  const existing=!!currentReading||water.length>0,canInput=rate>0&&currentOrPast&&!existing&&!later;
  const draft=drafts[l.id]??emptyDraft,prevInput=expected===null?draft.previous:readingText(expected);
  let estimate:ReturnType<typeof estimateWater>=null,validation='';
  if(canInput){try{estimate=estimateWater(prevInput,draft.current,rate);}catch(e){validation=e instanceof Error?e.message:'Invalid water reading.';}}
  const waterAmount=currentReading?.amount_minor??(water.length?water.reduce((n,b)=>n+b.amount_minor,0):estimate?.amount??null);
  return {l,unit,property,name,label,rate,expected,currentReading,later,existing,canInput,draft,prevInput,estimate,validation,rent,waste,wasteVoided,rentAmount,wasteAmount,waterAmount};
 }).sort((a,b)=>unitOrder.compare(a.label,b.label)||a.l.start_date.localeCompare(b.l.start_date)||a.l.id.localeCompare(b.l.id));
 const rows=allRows.filter(r=>!propertyFilter||r.property?.id===propertyFilter);
 const entered=rows.filter(r=>r.canInput&& (r.draft.current.trim()||r.draft.previous.trim()));
 const dueDate=due||(today()>period?today():period);
 const update=(id:string,key:keyof Draft,value:string)=>{setDrafts(prev=>({...prev,[id]:{...(prev[id]??emptyDraft),[key]:value}}));setError('');};
 function payload(row:typeof allRows[number]):WaterPayload{
  if(!row.canInput||!row.estimate||row.validation||!dueDate||dueDate<period)throw Error(row.label+': '+(row.validation||'Enter both valid meter readings and a due date.'));
  return {lease_id:row.l.id,period,due_date:dueDate,previous_milli:parseMeter(row.prevInput),current_milli:parseMeter(row.draft.current),expected_rate_minor:row.rate};
 }
 function clear(ids:string[]){setDrafts(old=>{const next={...old};for(const id of ids)delete next[id];return next;});}
 async function saveOne(row:typeof allRows[number]){
  setError('');try{if(await onIssue(payload(row)))clear([row.l.id]);}catch(e){setError(e instanceof Error?e.message:'Unable to record reading.');}
 }
 async function saveAll(e:FormEvent<HTMLFormElement>){
  e.preventDefault();setError('');
  try{
   if(!entered.length)return;
   if(entered.length>200)throw Error('Save up to 200 readings at a time; use the property filter or save individual rows.');
   const batch=entered.map(payload);
   if(await onIssueMany(batch))clear(batch.map(p=>p.lease_id));
  }catch(e){setError(e instanceof Error?e.message:'Unable to record readings.');}
 }
 const totalEntered=entered.reduce((n,r)=>n+(r.estimate?.amount??0),0);
 const selectedHistory=readings.filter(r=>r.period===period&&(!propertyFilter||allRows.some(row=>row.l.id===r.lease_id&&row.property?.id===propertyFilter)));
 return <>
 <form className="finance-form water-worksheet" onSubmit={saveAll}>
  <div className="water-toolbar">
   <label>Property<select value={propertyFilter} onChange={e=>{setPropertyFilter(e.target.value);setError('');}}><option value="">All properties</option>{s.properties.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
   <label>Water bill due date<input type="date" min={period} value={dueDate} required onChange={e=>setDue(e.target.value)}/></label>
   <div className="water-count"><strong>{rows.length} tenancies</strong><small>{rows.filter(r=>r.canInput).length} open for readings · {rows.filter(r=>r.existing).length} recorded</small></div>
  </div>
  <p>Enter each occupied unit's current reading. Previous readings and property rates are carried forward. Blank rows are skipped; zero usage must be entered explicitly. Rent and waste are shown from issued bills or the agreed monthly rates.</p>
  {!currentOrPast&&<p role="status">Future-month water readings cannot be submitted yet.</p>}
  {!rows.length&&<p className="rk-empty">No tenancies for this billing month.</p>}
  {rows.map(row=>{
   const {l,name,label,rate,expected,currentReading,later,existing,canInput,draft,prevInput,estimate,validation,rent,waste,wasteVoided,rentAmount,wasteAmount,waterAmount}=row;
   const labelSuffix=' — '+label+' / '+name;
   const status=existing?(currentReading?(currentReading.amount_minor===0?'Zero usage recorded':'Water billed'):'Water already billed'):later?'Later reading exists':!rate?'Water rate not set':!currentOrPast?'Future month':'Awaiting reading';
   return <section key={l.id} className="water-row" aria-label={'Monthly charges for '+label+' / '+name}>
    <header><div><strong>{label}</strong><small>{name} · {l.start_date}{l.end_date?' to '+l.end_date:''}</small></div><span className={'rk-badge '+(existing?'rk-approved':'rk-pending')}>{status}</span></header>
    <div className="water-fixed"><div><small>Rent {rent?'· issued':'· expected'}</small><strong>{money(rentAmount)}</strong></div><div><small>Waste {waste?'· issued':wasteVoided?'· waived':'· expected'}</small><strong>{money(wasteAmount)}</strong></div><div><small>Property water rate</small><strong>{rate?money(currentReading?.rate_minor??rate)+' / m³':'Not set'}</strong></div></div>
    {canInput?<div className="water-fields">
      <label>Previous meter reading (m³)<input aria-label={'Previous meter reading (m³)'+labelSuffix} type="number" min="0" max="999999999.999" step="0.001" value={prevInput} readOnly={expected!==null} onChange={e=>update(l.id,'previous',e.target.value)}/></label>
      <label>Current meter reading (m³)<input aria-label={'Current meter reading (m³)'+labelSuffix} type="number" min="0" max="999999999.999" step="0.001" value={draft.current} onChange={e=>update(l.id,'current',e.target.value)} placeholder="Enter reading"/></label>
      <div><small>Water charge</small><strong>{estimate?money(estimate.amount):'—'}</strong><small>{estimate?formatMeter(estimate.usage)+' m³ used':expected===null?'Enter starting reading':'Previous reading carried forward'}</small></div>
      <button className="rk-button rk-secondary" type="button" disabled={busy||!estimate||!!validation} onClick={()=>void saveOne(row)}>Record water usage</button>
    </div>:<p className="water-row-note">{currentReading?formatMeter(currentReading.previous_milli)+' → '+formatMeter(currentReading.current_milli)+' m³ · '+money(currentReading.amount_minor):existing?'An existing water bill is retained.':later?'A later meter reading is already recorded.':!rate?'Set this property’s water rate to enable metered billing.':'Choose the current or a past billing month.'}</p>}
    {validation&&<p role="alert" className="rk-message rk-error">{validation}</p>}
    <footer><span>Rent + waste + water {waterAmount===null?'(water pending)':''}</span><strong>{money(rentAmount+wasteAmount+(waterAmount??0))}{waterAmount===null?' + water':''}</strong></footer>
   </section>;
  })}
  <div className="water-batch"><div><strong>{entered.length} entered · {money(totalEntered)} water charges</strong><small>Saving entered readings issues bills only for non-zero usage; no payments are recorded.</small></div><button className="rk-button rk-primary" type="submit" disabled={busy||!entered.length||entered.some(r=>!r.estimate||!!r.validation)}>Save entered water readings</button></div>
  {error&&<p role="alert" className="rk-message rk-error">{error}</p>}
 </form>
 <div className="rk-table-wrap"><table><thead><tr><th>Tenancy / month</th><th>Previous → current</th><th>Usage</th><th>Rate</th><th>Charge</th><th>Action</th></tr></thead><tbody>{selectedHistory.length?selectedHistory.map(r=>{const l=s.leases.find(x=>x.id===r.lease_id);const bill=s.bills.find(b=>b.id===r.bill_id);const canVoid=!r.voided_at&&!readings.some(x=>x.lease_id===r.lease_id&&x.period>r.period&&!x.voided_at)&&(!bill||paid(s,bill.id)===0);return <tr key={r.id}><td><strong>{l?s.tenants.find(t=>t.id===l.tenant_id)?.name:'Tenancy'}</strong><small>{l?unitLabel(s,l.unit_id):''} · {r.period.slice(0,7)}</small></td><td>{formatMeter(r.previous_milli)} → {formatMeter(r.current_milli)}</td><td>{formatMeter(r.current_milli-r.previous_milli)} m³</td><td>{money(r.rate_minor)}/m³</td><td>{money(r.amount_minor)}<small>{r.voided_at?'Voided':bill?.reference||'No usage charge'}</small></td><td>{canVoid&&<button type="button" disabled={busy} className="rk-button rk-secondary rk-small" onClick={()=>{setVoidId(r.id);setVoidReason('');}}>Void reading</button>}</td></tr>}):<tr><td colSpan={6} className="rk-empty">No readings recorded for this month.</td></tr>}</tbody></table></div>
 {voidId&&<form className="rk-review-form finance-form" onSubmit={async e=>{e.preventDefault();if(await onVoid(voidId,voidReason.trim())){setVoidId('');setVoidReason('');}}}><h3>Void water reading?</h3><p>Only the latest unpaid reading for a tenancy may be voided. Existing payments and later readings cannot be overwritten.</p><label>Reason<input value={voidReason} minLength={3} maxLength={240} required onChange={e=>setVoidReason(e.target.value)}/></label><div className="rk-review-actions"><button type="button" className="rk-button rk-secondary" onClick={()=>setVoidId('')}>Cancel</button><button type="submit" className="rk-button rk-primary" disabled={busy}>Confirm void reading</button></div></form>}
 </>;
}
