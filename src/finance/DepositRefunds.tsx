'use client';
import {useState} from 'react';
import type {FormEvent} from 'react';
import {money,today,unitLabel,depositBalance,outstanding,chargeType,parseMinor} from './model';
import type {Snapshot} from './model';

type RefundPayload={lease_id:string;amount_minor:number;refunded_on:string;method:string;reference:string;notes:string;confirmed:boolean};
export default function DepositRefunds({snapshot:s,busy,onRecord,onVoid}:{snapshot:Snapshot;busy:boolean;onRecord:(p:RefundPayload)=>Promise<boolean>;onVoid:(id:string,reason:string)=>Promise<boolean>}){
 const [leaseId,setLeaseId]=useState(''),[voidId,setVoidId]=useState(''),[error,setError]=useState(''),[onlyEnded,setOnlyEnded]=useState(false);
 const leases=s.leases.filter(l=>!onlyEnded||(l.end_date&&l.end_date<=today()));
 const selected=s.leases.find(l=>l.id===leaseId);
 const balance=selected?depositBalance(s,selected.id):null;
 const arrears=selected?s.bills.filter(b=>b.lease_id===selected.id&&!b.voided_at&&chargeType(b)!=='security_deposit').reduce((n,b)=>n+outstanding(s,b),0):0;
 async function record(e:FormEvent<HTMLFormElement>){
  e.preventDefault();setError('');
  const f=new FormData(e.currentTarget);
  try{
   if(!selected||!balance)throw Error('Choose an ended tenancy.');
   const amount_minor=parseMinor(String(f.get('amount')??''));
   if(amount_minor>balance.held)throw Error('The refund exceeds the confirmed deposit funds held.');
   if(await onRecord({lease_id:selected.id,amount_minor,refunded_on:String(f.get('date')??''),method:String(f.get('method')??''),reference:String(f.get('reference')??''),notes:String(f.get('notes')??''),confirmed:f.get('confirmed')==='on'}))setLeaseId('');
  }catch(err){setError(err instanceof Error?err.message:'Unable to record refund.');}
 }
 return <>
  <div className="finance-pad finance-inline"><p>Deposit funds are not rent income. A recorded refund documents money already returned by the landlord; RentKenya never initiates a money transfer.</p><label><input type="checkbox" checked={onlyEnded} onChange={e=>setOnlyEnded(e.target.checked)}/> Ended tenancies only</label></div>
  <div className="rk-table-wrap"><table><thead><tr><th>Tenant / unit</th><th>Deposit billed</th><th>Confirmed received</th><th>Refunded</th><th>Funds held</th><th>Action</th></tr></thead><tbody>{leases.map(l=>{const b=depositBalance(s,l.id);return <tr key={l.id}><td><strong>{s.tenants.find(t=>t.id===l.tenant_id)?.name}</strong><small>{unitLabel(s,l.unit_id)} · {l.end_date?'Final day '+l.end_date:'Active / open-ended'}</small></td><td>{money(b.billed)}</td><td>{money(b.received)}</td><td>{money(b.refunded)}</td><td>{money(b.held)}{b.held<0&&<small className="rk-overdue">Deficit after a reversed or corrected payment; review the ledger.</small>}</td><td>{l.end_date&&l.end_date<=today()&&b.held>0?<button className="rk-button rk-secondary rk-small" disabled={busy} onClick={()=>{setLeaseId(l.id);setVoidId('');setError('');}}>Record deposit refund</button>:<small>{l.end_date&&l.end_date<=today()?'No refundable funds held':'End tenancy first'}</small>}</td></tr>;})}</tbody></table></div>
  {!leases.length&&<p className="rk-empty">No tenancies to show.</p>}
  {selected&&balance&&<form key={selected.id} className="rk-review-form finance-form finance-grid" onSubmit={record}>
   <h3 className="finance-span">Record a confirmed deposit refund</h3>
   <p className="finance-span">Confirmed funds held: {money(balance.held)}. This does not settle unpaid rent or utility charges.</p>
   {arrears>0&&<p className="rk-message rk-error finance-span">{money(arrears)} in non-deposit charges remains outstanding. Check the final agreement before recording a refund.</p>}
   <label>Refund amount (KES)<input name="amount" type="number" min="0.01" max={(Math.max(0,balance.held)/100).toFixed(2)} step="0.01" required defaultValue={(Math.max(0,balance.held)/100).toFixed(2)}/></label>
   <label>Refund payment date<input type="date" name="date" min={selected.end_date??today()} max={today()} required defaultValue={today()}/></label>
   <label>Refund payment method<input name="method" required maxLength={100} placeholder="e.g. bank transfer or cash"/></label>
   <label>Refund transaction / receipt reference<input name="reference" required maxLength={120}/></label>
   <label className="finance-span">Refund notes (optional)<textarea name="notes" maxLength={500}/></label>
   <label className="finance-span" style={{display:'flex',alignItems:'center',gap:8}}><input name="confirmed" type="checkbox" required style={{width:'auto'}}/> I confirm the refund was actually paid to the tenant.</label>
   {error&&<p role="alert" className="rk-message rk-error finance-span">{error}</p>}
   <div className="rk-review-actions finance-span"><button type="button" className="rk-button rk-secondary" onClick={()=>setLeaseId('')}>Cancel</button><button type="submit" className="rk-button rk-primary" disabled={busy}>Save confirmed refund</button></div>
  </form>}
  <div className="finance-pad"><h3>Refund records</h3></div>
  <div className="rk-table-wrap"><table><thead><tr><th>Tenant / unit</th><th>Date</th><th>Method / reference</th><th>Refunded amount</th><th>Status</th><th>Action</th></tr></thead><tbody>{(s.deposit_refunds??[]).map(r=>{const l=s.leases.find(x=>x.id===r.lease_id);return <tr key={r.id}><td><strong>{s.tenants.find(t=>t.id===l?.tenant_id)?.name}</strong><small>{unitLabel(s,l?.unit_id??'')}</small></td><td>{r.refunded_on}</td><td>{r.method}<small>{r.reference}</small></td><td>{money(r.amount_minor)}</td><td>{r.voided_at?'Voided':'Recorded'}</td><td>{!r.voided_at&&<button type="button" className="rk-button rk-secondary rk-small" disabled={busy} onClick={()=>{setVoidId(r.id);setLeaseId('');}}>Correct mistaken refund</button>}</td></tr>;})}</tbody></table></div>
  {!(s.deposit_refunds??[]).length&&<p className="rk-empty">No refunds recorded yet.</p>}
  {voidId&&<form className="rk-review-form finance-form" onSubmit={async e=>{e.preventDefault();const f=new FormData(e.currentTarget);if(await onVoid(voidId,String(f.get('reason')??'')))setVoidId('');}}><h3>Void incorrect refund record</h3><p>Only use this for an erroneous record. This does not reverse or recover a payment that was actually sent.</p><label>Correction reason<input name="reason" required minLength={3} maxLength={240}/></label><div className="rk-review-actions"><button type="button" className="rk-button rk-secondary" onClick={()=>setVoidId('')}>Cancel</button><button className="rk-button rk-primary" type="submit" disabled={busy}>Confirm refund correction</button></div></form>}
 </>;
}
