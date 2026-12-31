# RentKenya

Kenya-focused rental management software. The original React/Supabase property listing app remains available; this release introduces an independently runnable **rent operations sandbox** so the finance workflow can be tested without real tenancy records, bank accounts, or credentials.

## Finance workspace

Open the demo to explore a fictional two-property portfolio with four leases and two monthly billing periods, closed as of 10 January 2027. All amounts are in KES.

- **Overview:** real calculations from the sample ledger — billed rent, paid balances, arrears, collection rates and property-level breakdown.
- **Reconciliation:** load a fictional CSV, preview exact bill-reference matches, accept new credits and quarantine invalid or conflicting rows. Duplicate transaction IDs cannot allocate twice. Partial payments leave rent owing; excess and unmatched receipts remain in the exception queue.
- **Exception review:** deliberately choose an eligible unpaid bill and an allocation amount. An overpayment linked to a tenant cannot be applied to another tenant.
- **Rent roll:** billing period, property and status filters; search by tenant, unit and reference.
- **Statements:** view each sample tenant's bills and applied credits, export a scoped CSV.
- **Credits & audit:** reverse a sample receipt to restore its allocated balances while retaining the original record; see import, review and reversal events.
- **Reset:** restore the fictional opening ledger. Data is held in memory and is discarded on reload.

This sandbox is a **working simulation**, not a live NCBA connector, payment processor, official statement, production tenancy system or financial record. Please use fictional CSVs only. It makes no bank or Supabase requests and stores no records on a server.

## Run and verify

Use Node.js 24 and npm.

```sh
npm ci
npm run typecheck
npm test
npm run build:demo
npx playwright install chromium
npm run test:browser
npm run dev:demo
```

The demo build is standalone in `dist-demo/`. Deploy **only that directory** for a public portfolio demonstration. On Vercel choose a separate project, Vite/Other, build command `npm run build:demo`, output directory `dist-demo`, and no environment variables.

The existing application still builds with `npm run build`; its demo entry is `/demo/index.html`. The original application needs a correctly configured Supabase project and a reviewed schema and security policy. Do not use the legacy simulated payment/maintenance screens as authoritative records.

The ledger module uses integer KES cents, exact bill references and deterministic preview/apply logic. All duplicate and conflict checks are re-evaluated at application time. Browser tests run an isolated static HTTP server, compare balances after import/allocation/reversal, test statement download, verify 320px/390px layouts and assert the demo makes no external requests or browser-storage writes. Unit tests cover money/date parsing, duplicate and contradictory transaction IDs, partial payments, overpayments, allocation boundaries, reversal and statement scope.

## Sample CSV

Load the included sample in the UI or paste fictional rows with exactly these columns:

```csv
transaction_id,date,reference,amount
DEMO-101,2027-01-05,RK-A101-202701,15000.00
DEMO-102,2027-01-06,RK-A102-202701,10000.00
DEMO-103,2027-01-06,RK-B201-202701,35000.00
DEMO-104,2027-01-07,UNKNOWN-01,8000.00
DEMO-101,2027-01-05,RK-A101-202701,15000.00
```

Amounts must be positive decimals without thousands separators (up to two decimal places). The date must be ISO YYYY-MM-DD and not after the demo closing date. A blank or unknown reference is held for manual review. The last row is intentionally identical to the first and will be skipped. Up to 500 rows and 100 KB per import are supported. Transaction IDs are normalized for this fictional single source only; real provider IDs require verified source-specific semantics.

## Path to production

See [Production reconciliation design and release gates](docs/production-reconciliation.md). No production database migration, bank account configuration, or real transaction testing has been performed.
