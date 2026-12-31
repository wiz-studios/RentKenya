import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseMinor,parseStatement,previewStatement,applyStatement,metrics,paidFor,outstanding,unallocated,allocateCredit,eligibleBills,reverseCredit,statementCSV} from '../src/rent-ops/ledger.ts';
import {createDemoLedger,SAMPLE_STATEMENT} from '../src/rent-ops/fixtures.ts';
const header='transaction_id,date,reference,amount\n';

test('snapshot reflects actual demo bills and seeded payments, not hardcoded dashboard totals',()=>{
  const s=metrics(createDemoLedger(),'2027-01');
  assert.deepEqual(s,{expected:9500000,collected:3200000,outstanding:6300000,overdue:6800000,unallocated:0,queue:0,paid:1,total:4,rate:34});
});
test('minor units are calculated exactly and invalid values rejected',()=>{
  assert.equal(parseMinor('0.01'),1);
  assert.equal(parseMinor('100.5'),10050);
  for(const value of ['0','-1','1e5','25,000','3.123','NaN','10000000.01','Infinity'])assert.throws(()=>parseMinor(value));
});
test('CSV validation, quoted cells, blank references and strict calendar dates',()=>{
  const r=parseStatement('\uFEFF'+header+'DEMO-X,2027-01-05,"rk-a101-202701","100.50"\r\nDEMO-Y,2027-02-30,,100\r\nDEMO-Z,2027-01-05,,50');
  assert.equal(r[0].row.reference,'RK-A101-202701');
  assert.equal(r[0].row.amount,10050);
  assert.ok(r[1].error);
  assert.equal(r[2].row.reference,'');
  assert.throws(()=>parseStatement('name,amount\nX,10'));
  assert.throws(()=>parseStatement(header+'DEMO,2027-01-01,"unclosed,100'));
});
test('sample preview is non-mutating and applies exact, partial, overpaid and unmatched credits',()=>{
  const ledger=createDemoLedger();
  const p=previewStatement(ledger,SAMPLE_STATEMENT);
  assert.deepEqual(p.map(x=>x.status),['matched','partial','partial','unallocated','duplicate']);
  assert.equal(ledger.credits.length,6);
  const {ledger:next}=applyStatement(ledger,SAMPLE_STATEMENT);
  const m=metrics(next,'2027-01');
  assert.equal(m.collected,8700000);
  assert.equal(m.outstanding,800000);
  assert.equal(m.overdue,1300000);
  assert.equal(m.unallocated,1300000);
  assert.equal(m.queue,2);
  assert.equal(next.audit.length,1);
  assert.equal(ledger.credits.length,6);
});
test('re-importing the same statement cannot credit any bill twice',()=>{
  const {ledger}=applyStatement(createDemoLedger(),SAMPLE_STATEMENT);
  const again=applyStatement(ledger,SAMPLE_STATEMENT);
  assert.equal(again.ledger,ledger);
  assert.ok(again.preview.every(p=>p.status==='duplicate'));
});
test('conflicting rows with identical IDs are quarantined together',()=>{
  const base=createDemoLedger();
  const rows=header+'DUPE,2027-01-05,RK-A101-202701,100\nDUPE,2027-01-05,RK-A101-202701,200';
  const p=applyStatement(base,rows);
  assert.deepEqual(p.preview.map(x=>x.status),['conflict','conflict']);
  assert.equal(p.ledger,base);
});
test('a changed transaction with an existing ID is not credited',()=>{
  const {ledger}=applyStatement(createDemoLedger(),SAMPLE_STATEMENT);
  assert.equal(previewStatement(ledger,header+'DEMO-101,2027-01-05,RK-A101-202701,15001')[0].status,'conflict');
});
test('multiple credits against one bill cannot exceed its outstanding balance',()=>{
  const result=applyStatement(createDemoLedger(),header+'PART-1,2027-01-04,RK-A102-202701,10000\nPART-2,2027-01-04,RK-A102-202701,10000');
  assert.equal(paidFor(result.ledger,'A102-2027-01'),1800000);
  assert.equal(unallocated(result.ledger.credits.find(c=>c.id==='PART-2')),200000);
});
test('unmatched credit requires explicit eligible allocation and caps amount',()=>{
  let {ledger}=applyStatement(createDemoLedger(),SAMPLE_STATEMENT);
  assert.throws(()=>allocateCredit(ledger,'DEMO-104','A102-2027-01',800001));
  assert.throws(()=>allocateCredit(ledger,'DEMO-104','B202-2027-01',100));
  ledger=allocateCredit(ledger,'DEMO-104','A102-2027-01',800000);
  assert.equal(outstanding(ledger,ledger.bills.find(b=>b.id==='A102-2027-01')),0);
  assert.equal(metrics(ledger,'2027-01').unallocated,500000);
});
test('overpayment remains with the original tenant and cannot credit another tenant',()=>{
  const {ledger}=applyStatement(createDemoLedger(),SAMPLE_STATEMENT);
  const credit=ledger.credits.find(c=>c.id==='DEMO-103');
  assert.equal(unallocated(credit),500000);
  assert.deepEqual(eligibleBills(ledger,credit),[]);
  assert.throws(()=>allocateCredit(ledger,'DEMO-103','A101-2026-12',500000));
});
test('reversal retains evidence, restores rent balances and cannot be reversed twice',()=>{
  let {ledger}=applyStatement(createDemoLedger(),SAMPLE_STATEMENT);
  ledger=reverseCredit(ledger,'DEMO-101','Sample bank reversal');
  assert.equal(outstanding(ledger,ledger.bills.find(b=>b.id==='A101-2027-01')),1500000);
  assert.equal(ledger.credits.find(c=>c.id==='DEMO-101').reversed,true);
  assert.equal(previewStatement(ledger,SAMPLE_STATEMENT)[0].status,'duplicate');
  assert.throws(()=>reverseCredit(ledger,'DEMO-101','Repeated reversal'));
});
test('statement export isolates the selected sample tenant',()=>{
  const csv=statementCSV(createDemoLedger(),'T001');
  assert.match(csv,/RK-A101-202701/);
  assert.match(csv,/RK-A101-202612/);
  assert.doesNotMatch(csv,/RK-A102/);
  assert.match(csv,/15000\.00/);
});
