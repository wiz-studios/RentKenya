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

The Next.js App Router serves the production application at `/`, `/admin` and the established email callback `/finance/index.html`. The old demo URL redirects to the product. Legacy marketplace pages remain under `src/legacy-pages` and are not part of Next.js routing. The app uses the public Supabase URL and **publishable** key for the dedicated RentKenya Production project; no database password, secret or service-role key is embedded in the browser. Set only `NEXT_PUBLIC_RENTKENYA_SUPABASE_URL` and `NEXT_PUBLIC_RENTKENYA_SUPABASE_PUBLISHABLE_KEY` for an explicit public configuration; production CSP trusts only the dedicated project origin.

The additive migration is `supabase/migrations/20261231192000_rentkenya_finance.sql`. Apply **only this migration** to a dedicated new database, not the historical marketplace migration chain. It was installed on the isolated RentKenya Production Supabase project on 31 December 2026. The public site URL and precise auth callback were configured. No real tenant or financial data was migrated.

See [security and operational requirements](docs/production-reconciliation.md) for launch limitations and the NCBA integration path. In particular, confirm email delivery for external landlords (Supabase's default SMTP has restrictions), set up appropriate backups and privacy/retention processes, run an independent security review and verify provider notification semantics before a wider rollout.

## Platform administration and choice of payment method

RentKenya now has two separately enforced account roles. Landlords sign up, verify email, and request access; only an approved landlord can view or modify its own portfolio. The platform administrator signs in at `/admin`, can approve/suspend/reactivate landlord accounts, and sees account identifiers and aggregate occupancy counts, never tenant names, payment destinations, statements or receipt records. Actions require a reason and leave an audit entry. Suspension applies to database reads and writes immediately; the interface checks status when focused and periodically. All plans are free; payment/subscription billing is not connected.

**Deploy the production finance migration first, then the platform migration** `20261231195000_rentkenya_platform.sql` in the same Supabase project. Bootstrap the verified platform owner from Supabase's trusted SQL editor, after the intended email is confirmed. Never put admin permissions in public sign-up metadata or a browser key. Replace the address below with the exact owner-approved email:

```sql
INSERT INTO public.rk_platform_admins (user_id)
SELECT id FROM auth.users
WHERE lower(email) = lower('owner@example.invalid') AND email_confirmed_at IS NOT NULL
ON CONFLICT DO NOTHING;
```

For a public launch, configure custom SMTP for external landlord verification/reset (Supabase's built-in mailer is restricted to team addresses), take tested backups, and review access controls before accepting live tenant records. Automatic payment integrations require the actual receiving landlord's provider/API agreement, signed webhook validation and unique payment identifiers.

Landlords can add independent bank, M-Pesa Paybill/Till, mobile money, cash or other receiving methods. Record confirmed payments individually or import the normalized statement CSV. Payment instructions and receiving destinations are private owner records, not secrets; never enter passwords, PINs or API credentials. Archive methods rather than deleting historical credits; a changed destination requires a new source. No payments are initiated or held by RentKenya.

## Next.js architecture and release checks

The App Router hosts the same client workspace at `/`, `/admin`, and the existing Supabase email callback `/finance/index.html`. Database migration and authentication storage key are unchanged. The public Supabase URL/publishable key are the only allowed client configuration; never use a service-role key in public variables. The Next.js proxy generates a per-request CSP nonce. Vercel uses the Next.js framework preset and existing project URLs. Use the committed lockfile and run typecheck, build, seven SQL integration tests and the browser flow before promoting. The new build intentionally rejects publicly prefixed privileged environment variables.

### Bulk unit builder
Select a property and choose **Add multiple units**. Generate a numbered sequence (prefix, start, count, padding), or paste up to 100 custom names. Preview, adjust individual rent/condition, resolve duplicates, then commit the full batch. Existing units and leases remain unchanged. SQL migration `20261231202500_rentkenya_bulk_units.sql` adds a landlord-scoped, atomic RPC with duplicate checks, the same owner lock as individual writes and an audit event. Install it before deploying the new frontend.

### Tenant charges and first-month rent
The charge ledger migration `20261231203500_rentkenya_charge_ledger.sql` preserves all existing bills and introduces deposit, utilities, service, parking and other charge categories. Each charge has its own payment reference and idempotent creation request; the existing reconciliation engine allocates to the exact reference or allows same-tenant manual allocation. Rent statistics exclude non-rent charges and refundable deposits. Deposits are separate from rent income; confirmed outgoing refunds are tracked in the move-out ledger, and the balance held is received less recorded refunds. Set the first-month lease policy to prorated or full agreed rent. An issued rent bill is never rewritten: void an unpaid incorrect first-month bill before editing policy and regenerating. Lease dropdowns exclude maintenance and overlapping occupied or reserved units; backend checks still enforce no overlap.

### Automatic tenant charges

- In **Properties & units**, set the fixed monthly waste fee per tenancy and metered water rate in KES/m³. Zero disables the respective charge. Fee changes apply from the current month, never rewriting previously issued bills.
- In **Tenants & leases**, the mandatory refundable deposit defaults to the agreed monthly rent and can be edited to another positive amount. Creating the lease atomically issues the first rent (full or prorated according to the selected policy) and deposit as separate unpaid bills, each due on move-in and with its own reference. Later monthly generation skips the already-issued first rent. Payments must be recorded from confirmed receipts.
- The hosted `20270101010100_rentkenya_waste_cron.sql` migration schedules daily checks at 00:05 EAT; the database issues a fixed waste bill once for each active lease/month and skips deliberately waived (voided) bills. New lease creation also checks the current month. The manual monthly billing button also fills missing waste fees without reinstating deliberately voided charges.
- In **Rent bills → Monthly billing worksheet**, each occupied tenancy has its own water-reading fields, prefilled rent and waste, property rate, and calculated monthly total. Enter individual meter readings (m³, up to three decimals) and save the entered rows together in one atomic batch, or record a single row. Prior readings carry forward automatically. The database calculates and locks the charge rate; zero usage records a reading without issuing a bill. Only the latest unpaid reading can be voided. This does not collect or transfer payments.


- **Edit lease** corrects agreed rent and due day, with an optional explicit recalculation of wholly unpaid rent bills. **Edit amount** on an unpaid bill preserves its reference, original amount and reason in the audit trail. Paid/partially paid bills and calculated water amounts cannot be overridden.

### Production lifecycle and reconciliation
- The hosted `20270101014100_rentkenya_rent_cron.sql` schedules rent generation daily at 00:06 EAT, in addition to waste billing at 00:05 EAT. The current month is billed once per occupied tenancy. The scheduler skips intentionally voided bills and future/ended tenancies.
- To record move-out, set the inclusive final occupancy date. Explicitly retain agreed final-month issued charges with an audited reason, or resolve incorrect unpaid charges first. The unit is available from the following day. A deposit refund records an already completed outgoing payment, never initiates a transfer, requires a confirmed receipt and cannot exceed collected deposit funds less refunds. All original records and corrections are audited.
- Payment receipts now distinguish overpayment from partial payment. Duplicate electronic receiving destinations are rejected, including repeat imports through an existing equivalent source. Release a mistaken allocation without reversing real cash; the original tenant reference remains binding. Separate bill, receipt/credit and deposit-refund CSVs are available for the selected tenant.
- Owner isolation is enforced in SQL, including RLS on new refund records. Live bank/M-Pesa notification integrations, external security testing, administrator MFA enrollment, and backup restore rehearsal remain separate launch checks.
