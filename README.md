# RentKenya — landlord property management

RentKenya is a landlord workspace for managing rental properties, units, tenants, leases, rent bills, statement-based reconciliation, maintenance and tenant statements in KES. The production application opens to an authenticated account, with an empty portfolio for a new landlord. It uses a dedicated Supabase Postgres database, not the legacy marketplace schema or the fictional prototype.

## Landlord workflow

1. **Properties & units:** create and edit properties (type, location, address, description), register units, set asking rent and maintenance condition. Occupancy is calculated from active leases.
2. **Tenants & leases:** register tenant contact records, assign units and agree monthly rent, due day and lease dates. Overlapping leases for a unit are rejected. Ending a lease does not silently rewrite issued bills.
3. **Rent bills:** generate one active monthly bill for each eligible lease, with calendar-day proration for partial months and a unique payment reference. Re-running generation does not duplicate bills. An unpaid incorrect bill can be voided with a recorded reason; paid bills cannot be silently voided.
4. **Reconciliation:** register a stable nickname for each receiving account, import confirmed settled KES credits, preview exact bill-reference matches and review exceptions. Server-side transactions recheck all allocations, reject duplicate/conflicting transaction IDs across imports into the same source, cap allocations, and prevent cross-owner writes.
5. **Maintenance:** log unit issues, priorities and progress.
6. **Statements & audit:** export a selected tenant's rent statement, review credits, and record a confirmed reversal (which restores affected rent balances and preserves the original receipt). No money moves through this application.

Incoming transfer notifications or direct NCBA connectivity are not integrated. The actual statement importer expects a normalized CSV with `transaction_id,date,reference,amount`, ISO dates not in the future, positive KES decimals, and original stable IDs. Use a distinct source for each receiving account; do not enter bank login details or account numbers as source nicknames. Receipt dates and rent aging use East Africa time.

## Deployment

- `npm ci`
- `npm run typecheck`
- `npm run build`
- `npm run test:finance`
- `npx playwright install chromium` and `npm run test:finance:browser`

The default Vite build serves the real product at `/` and `/finance/index.html`. The old demo URL redirects to the product. The older marketplace code remains in the repository but is not built into this production entry. The private app uses the public Supabase URL and **publishable** key for the dedicated RentKenya Production project; no database password, secret or service-role key is embedded in the browser. For local testing, override with `VITE_FINANCE_SUPABASE_URL` and `VITE_FINANCE_SUPABASE_ANON_KEY`.

The additive migration is `supabase/migrations/20261231192000_rentkenya_finance.sql`. Apply **only this migration** to a dedicated new database, not the historical marketplace migration chain. It was installed on the isolated RentKenya Production Supabase project on 31 December 2026. The public site URL and precise auth callback were configured. No real tenant or financial data was migrated.

See [security and operational requirements](docs/production-reconciliation.md) for launch limitations and the NCBA integration path. In particular, confirm email delivery for external landlords (Supabase's default SMTP has restrictions), set up appropriate backups and privacy/retention processes, run an independent security review and verify provider notification semantics before a wider rollout.
