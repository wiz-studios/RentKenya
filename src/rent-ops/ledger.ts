// Sandbox ledger. Integer KES minor units; no networking, accounts, or storage.
export type Bill = {
  id: string; tenantId: string; tenant: string; property: string; unit: string;
  period: string; due: string; reference: string; amount: number;
};
export type Credit = {
  id: string; date: string; reference: string; amount: number;
  allocations: {billId: string; amount: number}[];
  reversed: boolean;
};
export type AuditEvent = {id: number; action: 'import' | 'allocate' | 'reverse'; detail: string};
export type Ledger = {bills: Bill[]; credits: Credit[]; audit: AuditEvent[]};
export type StatementRow = {id: string; date: string; reference: string; amount: number};
export type PreviewRow = {
  line: number; row?: StatementRow; status: 'matched' | 'partial' | 'unallocated' | 'duplicate' | 'invalid' | 'conflict';
  billId?: string; allocated: number; note: string;
};
export const AS_OF = '2027-01-10';
export const MINOR = 100;
export const MAX_ROWS = 500;
const MAX_CSV = 100_000;
const MAX_PAYMENT = 1_000_000_000; // KSh 10 million per synthetic credit
const validRef = /^[A-Z0-9-]{1,50}$/;
const validId = /^[A-Z0-9_-]{1,50}$/;
export const normalRef = (ref: string) => ref.trim().toUpperCase();
export function money(amount: number): string {
  return new Intl.NumberFormat('en-KE',{style:'currency',currency:'KES',currencyDisplay:'code',maximumFractionDigits:2,minimumFractionDigits:2}).format(amount/MINOR);
}
function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value+'T00:00:00Z');
  return !isNaN(parsed.getTime()) && parsed.toISOString().slice(0,10)===value;
}
export function parseMinor(value: string): number {
  const input=value.trim();
  if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(input)) throw new Error('Amount must be a positive KES decimal without commas.');
  const [whole,fraction='']=input.split('.');
  const result=Number(whole)*100+Number(fraction.padEnd(2,'0'));
  if (!Number.isSafeInteger(result)||result<=0||result>MAX_PAYMENT) throw new Error('Amount must be above zero and at most KES 10,000,000.');
  return result;
}
// RFC-style quoted cells (including escaped quotes); reject unclosed/malformed quotes.
function csvRows(input: string): string[][] {
  if (input.length>MAX_CSV) throw new Error('Use a sample statement smaller than 100 KB.');
  const s=input.replace(/^\uFEFF/,'').replace(/\r\n/g,'\n').replace(/\r/g,'\n');
  const rows:string[][]=[]; let row:string[]=[], cell='', quoted=false, closed=false;
  const pushCell=()=>{row.push(cell);cell='';closed=false;};
  const pushRow=()=>{pushCell();rows.push(row);row=[];};
  for(let i=0;i<s.length;i++){
    const c=s[i];
    if(quoted){
      if(c==='"'){
        if(s[i+1]==='"'){cell+='"';i++;}else{quoted=false;closed=true;}
      }else cell+=c;
    }else if(c===','){pushCell();}
    else if(c==='\n'){pushRow();}
    else if(c==='"'&&!cell&&!closed){quoted=true;}
    else if(c==='"'||closed){throw new Error('A CSV cell contains malformed quoting.');}
    else cell+=c;
  }
  if(quoted) throw new Error('A quoted CSV cell is not closed.');
  if(cell||row.length||closed) pushRow();
  return rows.filter(r=>r.some(c=>c.trim()));
}
export function parseStatement(input:string): {line:number;row?:StatementRow;error?:string}[] {
  const rows=csvRows(input);
  if(rows[0]?.map(x=>x.trim().toLowerCase()).join(',')!=='transaction_id,date,reference,amount')
    throw new Error('Use columns transaction_id,date,reference,amount in that order.');
  if(rows.length<2) throw new Error('Add at least one sample transaction.');
  if(rows.length-1>MAX_ROWS) throw new Error('Limit each import to 500 rows.');
  return rows.slice(1).map((r,index)=>{
    const line=index+2;
    try{
      if(r.length!==4) throw new Error('Expected exactly four columns.');
      const [idRaw,dateRaw,referenceRaw,amountRaw]=r;
      const id=idRaw.trim().toUpperCase(), date=dateRaw.trim(), reference=normalRef(referenceRaw);
      if(!validId.test(id)) throw new Error('Use a sample transaction ID with letters, numbers, hyphens or underscores.');
      if(!validDate(date)||date>AS_OF) throw new Error('Use a valid booking date on or before the demo closing date.');
      if(reference&&!validRef.test(reference)) throw new Error('Use a sample reference with letters, numbers and hyphens.');
      return {line,row:{id,date,reference,amount:parseMinor(amountRaw)}};
    }catch(error){return {line,error:error instanceof Error?error.message:'Invalid row.'};}
  });
}
export const paidFor = (ledger:Ledger,billId:string) => ledger.credits.reduce((sum,credit)=>
  sum+(credit.reversed?0:credit.allocations.filter(a=>a.billId===billId).reduce((n,a)=>n+a.amount,0)),0);
export const outstanding = (ledger:Ledger,bill:Bill) => Math.max(0,bill.amount-paidFor(ledger,bill.id));
export const unallocated = (credit:Credit) => credit.reversed?0:credit.amount-credit.allocations.reduce((n,a)=>n+a.amount,0);
export function billStatus(ledger:Ledger,bill:Bill) {
  const paid=paidFor(ledger,bill.id);
  return paid===bill.amount?'Paid':paid>0?'Partial':bill.due<AS_OF?'Overdue':'Due';
}
function sameCredit(a:StatementRow,b:StatementRow){
  return a.id===b.id&&a.date===b.date&&a.reference===b.reference&&a.amount===b.amount;
}
function importedCredit(row:StatementRow, billId?:string, allocated=0):Credit{
  return {...row,allocations:billId&&allocated>0?[{billId,amount:allocated}]:[],reversed:false};
}
function event(ledger:Ledger,action:AuditEvent['action'],detail:string):Ledger{
  return {...ledger,audit:[{id:(ledger.audit[0]?.id??0)+1,action,detail},...ledger.audit]};
}
export function previewStatement(ledger:Ledger,input:string):PreviewRow[]{
  let working:Ledger={...ledger,credits:[...ledger.credits]};
  const parsed=parseStatement(input);
  // Conflicting IDs in a batch are quarantined in both directions, not first-wins.
  const conflicting=new Set<string>(), byId=new Map<string,StatementRow>();
  for(const {row} of parsed){
    if(!row) continue;
    const previous=byId.get(row.id);
    if(previous&&!sameCredit(previous,row)) conflicting.add(row.id);
    else byId.set(row.id,row);
  }
  return parsed.map(({line,row,error})=>{
    if(!row) return {line,status:'invalid',allocated:0,note:error??'Invalid row.'};
    if(conflicting.has(row.id)) return {line,row,status:'conflict',allocated:0,note:'Transaction ID has conflicting details in this batch. None of its rows will be applied.'};
    const existing=working.credits.find(c=>c.id===row.id);
    if(existing) return {line,row,status:sameCredit(existing,row)?'duplicate':'conflict',allocated:0,
      note:sameCredit(existing,row)?'Already imported; no second credit.':'Existing transaction ID has different details. Not imported.'};
    const matches=working.bills.filter(b=>normalRef(b.reference)===row.reference);
    const bill=matches.length===1?matches[0]:undefined;
    const before=bill?outstanding(working,bill):0;
    const allocated=Math.min(row.amount,before);
    working={...working,credits:[...working.credits,importedCredit(row,bill?.id,allocated)]};
    return {line,row,billId:bill?.id,allocated,status:allocated===0?'unallocated':allocated===row.amount&&allocated===before?'matched':'partial',
      note:allocated===0?(bill?'Bill already paid; credit held for review.':matches.length>1?'Reference ambiguous; credit held for review.':'No exact bill reference; credit held for review.')
        :allocated<row.amount?'Excess credit held for review.':allocated<before?'Partial payment; remaining rent stays due.':'Allocated to exact bill reference.'};
  });
}
export function accepted(row:PreviewRow){return row.status==='matched'||row.status==='partial'||row.status==='unallocated';}
export function applyStatement(ledger:Ledger,input:string):{ledger:Ledger;preview:PreviewRow[]}{
  // Always re-preview against current ledger; stale previews cannot post twice.
  const preview=previewStatement(ledger,input);
  const rows=preview.filter(accepted);
  if(!rows.length) return {ledger,preview};
  const credits=rows.map(p=>importedCredit(p.row!,p.billId,p.allocated));
  const next={...ledger,credits:[...ledger.credits,...credits]};
  return {ledger:event(next,'import',`${credits.length} sample credits imported · ${money(credits.reduce((n,c)=>n+c.amount,0))}`),preview};
}
export function eligibleBills(ledger:Ledger,credit:Credit):Bill[]{
  if(credit.reversed||unallocated(credit)<=0) return [];
  const allocatedTenant=credit.allocations.length?ledger.bills.find(b=>b.id===credit.allocations[0].billId)?.tenantId:undefined;
  // If an exact reference exists, residual credit stays with that tenant even if its bill was already paid.
  const exact=ledger.bills.filter(b=>normalRef(b.reference)===credit.reference);
  const tenant=allocatedTenant??(exact.length===1?exact[0].tenantId:undefined);
  return ledger.bills.filter(b=>(!tenant||b.tenantId===tenant)&&outstanding(ledger,b)>0);
}
export function allocateCredit(ledger:Ledger,creditId:string,billId:string,amount:number):Ledger{
  const credit=ledger.credits.find(c=>c.id===creditId);
  const bill=credit&&eligibleBills(ledger,credit).find(b=>b.id===billId);
  if(!credit||!bill||!Number.isSafeInteger(amount)||amount<=0||amount>unallocated(credit)||amount>outstanding(ledger,bill))
    throw new Error('Allocation must target an eligible unpaid bill and cannot exceed the credit or balance.');
  const next={...ledger,credits:ledger.credits.map(c=>c.id===creditId?
    {...c,allocations:[...c.allocations,{billId,amount}]}:c)};
  return event(next,'allocate',`${creditId} → ${bill.reference} · ${money(amount)}`);
}
export function reverseCredit(ledger:Ledger,creditId:string,reason:string):Ledger{
  const credit=ledger.credits.find(c=>c.id===creditId);
  const clean=reason.trim();
  if(!credit||credit.reversed||clean.length<3||clean.length>120) throw new Error('Choose an active credit and give a reason of 3–120 characters.');
  return event({...ledger,credits:ledger.credits.map(c=>c.id===creditId?{...c,reversed:true}:c)},'reverse',`${creditId} · ${money(credit.amount)} · ${clean}`);
}
export function metrics(ledger:Ledger,period:string){
  const bills=ledger.bills.filter(b=>b.period===period);
  const expected=bills.reduce((n,b)=>n+b.amount,0);
  const collected=bills.reduce((n,b)=>n+paidFor(ledger,b.id),0);
  return {expected,collected,outstanding:expected-collected,
    overdue:ledger.bills.filter(b=>b.due<AS_OF).reduce((n,b)=>n+outstanding(ledger,b),0),
    unallocated:ledger.credits.reduce((n,c)=>n+unallocated(c),0),
    queue:ledger.credits.filter(c=>unallocated(c)>0).length,
    paid:bills.filter(b=>outstanding(ledger,b)===0).length,total:bills.length,
    rate:expected?Math.round(collected/expected*100):0};
}
export function statementCSV(ledger:Ledger,tenantId:string){
  const cell=(value:string|number)=>{
    let text=String(value);
    if(typeof value==='string'&&/^[=+\-@\t\r\n]/.test(text))text="'"+text;
    return '"'+text.replace(/"/g,'""')+'"';
  };
  const format=(amount:number)=>(amount/100).toFixed(2);
  const rows=[['period','property','unit','reference','due_date','rent_kes','allocated_kes','balance_kes','status'],
    ...ledger.bills.filter(b=>b.tenantId===tenantId).map(b=>[b.period,b.property,b.unit,b.reference,b.due,format(b.amount),format(paidFor(ledger,b.id)),format(outstanding(ledger,b)),billStatus(ledger,b)])];
  return rows.map(row=>row.map(cell).join(',')).join('\r\n')+'\r\n';
}
