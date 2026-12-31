import type {Bill, Credit, Ledger} from './ledger.ts';
const leases=[
  {tenantId:'T001',tenant:'Sample Tenant A',property:'Greenview Court',unit:'A101',rent:25000},
  {tenantId:'T002',tenant:'Sample Tenant B',property:'Greenview Court',unit:'A102',rent:18000},
  {tenantId:'T003',tenant:'Sample Tenant C',property:'Lakeview Flats',unit:'B201',rent:30000},
  {tenantId:'T004',tenant:'Sample Tenant D',property:'Lakeview Flats',unit:'B202',rent:22000},
];
export const PERIODS=[{value:'2027-01',label:'January 2027'},{value:'2026-12',label:'December 2026'}];
export const SAMPLE_STATEMENT=[
  'transaction_id,date,reference,amount',
  'DEMO-101,2027-01-05,RK-A101-202701,15000.00',
  'DEMO-102,2027-01-06,RK-A102-202701,10000.00',
  'DEMO-103,2027-01-06,RK-B201-202701,35000.00',
  'DEMO-104,2027-01-07,UNKNOWN-01,8000.00',
  'DEMO-101,2027-01-05,RK-A101-202701,15000.00',
].join('\n');
export function createDemoLedger():Ledger{
  const bills:Bill[]=PERIODS.flatMap(({value:period})=>leases.map(({rent,...lease})=>({
    ...lease,period,id:lease.unit+'-'+period,due:period+'-05',reference:'RK-'+lease.unit+'-'+period.replace('-',''),amount:rent*100
  })));
  const credits:Credit[]=[];
  for(const bill of bills){
    const amount=bill.period==='2026-12'?(bill.unit==='A101'?20000:bill.amount/100)*100:
      bill.unit==='A101'?10000*100:bill.unit==='B202'?bill.amount:0;
    if(amount)credits.push({id:'OPEN-'+bill.unit+'-'+bill.period.replace('-',''),date:bill.due,reference:bill.reference,
      amount,allocations:[{billId:bill.id,amount}],reversed:false});
  }
  return {bills,credits,audit:[]};
}
