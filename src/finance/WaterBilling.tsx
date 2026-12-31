'use client';
import {useState} from 'react';
import type {FormEvent} from 'react';
import {money,today,unitLabel} from './model';
import type {Snapshot} from './model';

export function parseMeter(value:string){
 const v=value.trim();
 if(!/^\d{1,9}(?:\.\d{1,3})?$/.test(v))throw Error('Enter a non-negative meter reading with up to three decimal places.');
 const [whole,fraction='']=v.split('.');
 return Number(whole)*1000+Number(fraction.padEnd(3,'0'));
}
const readingText=(milli:number)=>(milli/1000).toFixed(3);
const formatMeter=(milli:number)=>new Intl.NumberFormat('en-KE',{maximumFractionDigits:3}).format(milli/1000);
type Payload={lease_id:string;period:string;due_date:string;previous_milli:number;current_milli:number;expected_rate_minor:number};
export default function WaterBilling({snapshot:s,period,busy,onIssue,onVoid}:{snapshot:Snapshot;period:string;busy:boolean;onIssue:(p:Payload)=>Promise<boolean>;onVoid:(id:string,reason:string)=>Promise<boolean>}){
 const [leaseId,setLeaseId]=useState(''),[previous,setPrevious]=useState(''),[current,setCurrent]=useState(''),[due,setDue]=useState(''),[error,setError]=useState(''),[voidId,setVoidId]=useState(''),[voidReason,setVoidReason]=useState('');
 const propertyFor=(id:string)=>s.properties.find(p=>p.id===s.units.find(u=>u.id===id)?.property_id);
 const monthEnd=new Date(Date.UTC(Number(period.slice(0,4)),Number(period.slice(5,7)),0)).toISOString().slice(0,10);
 const meterLeases=s.leases.filter(l=>l.start_date<=monthEnd&&(!l.end_date||l.end_date>=period)&&(propertyFor(l.unit_id)?.water_rate_minor??0)>0);
 const lease=meterLeases.find(l=>l.id===leaseId);
 const rate=lease?propertyFor(lease.unit_id)?.water_rate_minor??0:0;
 const readings=s.water_readings??[];
 const history=readings.filter(r=>r.lease_id===leaseId&&!r.voided_at).sort((a,b)=>b.period.localeCompare(a.period));
 const expected=history.find(r=>r.period<period)?.current_milli??lease?.meter_opening_milli??null;
 const existing=history.some(r=>r.period>=period)||s.bills.some(b=>!b.voided_at&&b.lease_id===leaseId&&b.period===period&&b.charge_type==='water');
 const prevInput=expected===null?previous:readingText(expected);
 let usage:number|null=null;let estimate:number|null=null;
 try{if(current&&prevInput){usage=parseMeter(current)-parseMeter(prevInput);if(usage>=0&&rate>0)estimate=Math.round(usage*rate/1000);}}catch{/* server and submit validate */}
 async function submit(e:FormEvent<HTMLFormElement>){
  e.preventDefault();setError('');
  try{
   if(!lease||existing||period>today().slice(0,7)+'-01')throw Error('Choose an unbilled current or past meter month.');
   const previous_milli=parseMeter(prevInput),current_milli=parseMeter(current);
   if(current_milli<previous_milli)throw Error('Current reading cannot be below previous reading.');
   if(await onIssue({lease_id:lease.id,period,due_date:due||today(),previous_milli,current_milli,expected_rate_minor:rate})){setCurrent('');setPrevious('');setDue('');}
  }catch(err){setError(err instanceof Error?err.message:'Unable to record reading.');}
 }
 return <>
 <form className="finance-form finance-grid" onSubmit={submit}>
  <label>Metered tenancy<select value={lease?.id??''} required onChange={e=>{setLeaseId(e.target.value);setPrevious('');setCurrent('');setDue('');setError('');}}><option value="">Choose tenancy</option>{meterLeases.map(l=><option key={l.id} value={l.id}>{s.tenants.find(t=>t.id===l.tenant_id)?.name} · {unitLabel(s,l.unit_id)}</option>)}</select></label>
  <label>Property water rate <input readOnly value={rate?money(rate)+' / m³':'Set rate in property settings'}/></label>
  <label>Previous meter reading (m³)<input type="number" min="0" max="999999999.999" step="0.001" required value={prevInput} readOnly={expected!==null} onChange={e=>setPrevious(e.target.value)}/></label>
  <label>Current meter reading (m³)<input type="number" min="0" max="999999999.999" step="0.001" required value={current} onChange={e=>setCurrent(e.target.value)}/></label>
  <label>Water bill due date<input type="date" min={period} required value={due||today()} onChange={e=>setDue(e.target.value)}/></label>
  <div className="finance-align"><div><small>Calculated charge</small><br/><strong>{estimate===null?'—':money(estimate)}{usage!==null&&usage>=0?' · '+formatMeter(usage)+' m³':''}</strong></div><button className="rk-button rk-primary" disabled={busy||!lease||existing||period>today().slice(0,7)+'-01'} type="submit">Record water usage</button></div>
  <p className="finance-span">{!meterLeases.length?'No eligible metered tenancies. Add a water rate to a property first.':existing?'This tenancy already has a water bill or a reading for this or a later month.':expected===null?'For the first reading, enter the previous reading from the meter.':'Previous reading is carried forward automatically.'} Zero usage records the reading without creating a bill.</p>
  {error&&<p role="alert" className="rk-message rk-error finance-span">{error}</p>}
 </form>
 <div className="rk-table-wrap"><table><thead><tr><th>Tenancy / month</th><th>Previous → current</th><th>Usage</th><th>Rate</th><th>Charge</th><th>Action</th></tr></thead><tbody>{readings.length?readings.map(r=>{const l=s.leases.find(x=>x.id===r.lease_id);const bill=s.bills.find(b=>b.id===r.bill_id);return <tr key={r.id}><td><strong>{l?s.tenants.find(t=>t.id===l.tenant_id)?.name:'Tenancy'}</strong><small>{l?unitLabel(s,l.unit_id):''} · {r.period.slice(0,7)}</small></td><td>{formatMeter(r.previous_milli)} → {formatMeter(r.current_milli)}</td><td>{formatMeter(r.current_milli-r.previous_milli)} m³</td><td>{money(r.rate_minor)}/m³</td><td>{money(r.amount_minor)}<small>{r.voided_at?'Voided':bill?.reference||'No usage charge'}</small></td><td>{!r.voided_at&&<button type="button" disabled={busy} className="rk-button rk-secondary rk-small" onClick={()=>{setVoidId(r.id);setVoidReason('');}}>Void reading</button>}</td></tr>}):<tr><td colSpan={6} className="rk-empty">No readings yet.</td></tr>}</tbody></table></div>
 {voidId&&<form className="rk-review-form finance-form" onSubmit={async e=>{e.preventDefault();if(await onVoid(voidId,voidReason.trim())){setVoidId('');setVoidReason('');}}}><h3>Void water reading?</h3><p>Only the latest unpaid reading for a tenancy may be voided. Existing payments and later readings cannot be overwritten.</p><label>Reason<input value={voidReason} minLength={3} maxLength={240} required onChange={e=>setVoidReason(e.target.value)}/></label><div className="rk-review-actions"><button type="button" className="rk-button rk-secondary" onClick={()=>setVoidId('')}>Cancel</button><button type="submit" className="rk-button rk-primary" disabled={busy}>Confirm void reading</button></div></form>}
 </>;
}
