# Production reconciliation: implementation gates

The sandbox proves the interaction model on fictional data. It is deliberately separate from the legacy Supabase app and must not process actual financial records in its current state.

## Bank integration

Confirm with NCBA (or an authorized payment provider) whether tenant-initiated transfers into the landlord's existing bank account provide stable transaction IDs, structured tenant or virtual-account references, booking dates, settled status, amount and currency, and reversal identifiers. Obtain documented notification authentication, supported rails, reconciliation export formats, and duplicate/retry behavior. No API credentials or integration have been requested. Do not assume a payment initiation API reports every incoming bank transfer.

Begin with an approved, redacted statement format and synthetic bank fixtures. Use one tenant-specific billing reference per lease-period; if the bank cannot reliably preserve references, evaluate provider-supported virtual accounts. Match a settled KES credit only when the reference maps uniquely to an authorized bill. Do not match on tenant name or amount alone. Send ambiguous records, missing references, excess payments, refunds and reversals to review. Separate a real reversal from an internal allocation correction or refund. Do not move money automatically.

## Data model and transactions

A proposed persistent model (not deployed):

- Landlord account/membership and verified property ownership, with audited assignments.
- Rent bill: landlord, lease, billing period, due date, amount_minor, immutable reference; unique lease-period and landlord/reference.
- Imported bank event: landlord, source account, provider transaction ID, signed payload digest or statement batch reference, currency, amount_minor, date and settlement status; uniqueness on source account + provider ID, plus conflict review for contradictory records.
- Allocation journal: landlord, bank event, bill, minor units, actor, timestamp; append-only allocation and reversing events. Foreign keys must prevent cross-landlord associations.
- Import batch and audit records: source, row outcomes, actor, time and reconciliation totals. Do not store unnecessary full bank statement text or payer identity.

Use a database transaction (row locks on receipt and bill in stable order) for validating ownership, deduplication, allocation and audit writes. Reject over-allocation, currency mismatch and cross-owner links atomically. No direct writes to balances from the browser. Calculate balances from accepted ledger entries. Do not perform automatic refunds or payment initiation. Store credentials only server-side; verify notification authenticity and reconcile notifications to statements independently.

## Access and security

Before adding financial tables, audit the existing legacy ownership/RLS policies. Earlier migrations allow broadly visible listings and self-submitted properties; they are not a sufficient financial authorization boundary. Require verified ownership and least privilege for landlord and tenant accounts, test that a tenant sees only their own lease and statement, and ensure unauthorized parties cannot create or modify allocations, assignments or bank events. Review existing auth signup/profile creation and schema consistency, eliminate all remaining mock payment displays, and dedicate a non-production database for tests.

Use server-side validated uploads, source-specific canonical IDs, signed hooks, concurrency tests, immutable audit events, encrypted transport, backup/recovery checks, retention and privacy review. Validate real bank statement formats with the provider and customer before enabling matching. Run tenant isolation, retry, reversal, malformed input, and simultaneous-allocation tests in the dedicated database. The browser-only sandbox does not establish these production guarantees.

## Deployment

The public demonstration runs from `npm run build:demo` and serves `dist-demo/` only. It contains fictional data and no auth, storage or Supabase client from the legacy app. A distinct deployment preserves the existing property listing application. No paid services are needed for the demo.

### Local verification — 31 December 2026

Both Vite builds and the TypeScript check passed, along with all 12 ledger unit tests and both Chromium browser suites (desktop and 320/390 px mobile). The desktop test confirms imports, reconciliation, rejection of duplicate credits, allocation, reversal, isolated statement export and reset; no external requests or local/session storage writes occurred.

The original application's dependency audit reported six known advisories (four high and two low) in the legacy router/Supabase dependency graph. An attempted dependency-only upgrade was incompatible with the legacy generated schema types and was reverted. Those dependencies are not imported by the standalone demonstration. Resolve and independently test them, as well as the ownership/RLS gates above, before deploying the legacy app with real financial or tenant data. This is not a full security assessment.
