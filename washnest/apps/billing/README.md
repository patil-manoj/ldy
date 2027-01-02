# Wash Nest Billing

The billing application is a React/Vite PWA served by Cloudflare Pages. All business-data operations go through Pages Functions in \`functions/api\`, which authenticate the Supabase Auth user, check the user's Wash Nest staff role, and call PostgreSQL using a server-side service-role secret.

## Architecture

\`\`\`
Browser / installed PWA
  React + Vite
      |
      | same-origin /api/* requests with Supabase access token
      v
Cloudflare Pages Functions
  Authentication + staff permissions + input validation
      |
      | server-side Supabase service-role credential
      v
Supabase PostgreSQL
  Customers, orders, items, payments, history, prices, expenses, settings
\`\`\`

The browser only contains the Supabase URL and public anon/publishable key. The Supabase service-role key must exist only as a Cloudflare Pages Function secret.

## Features retained

- New bills, customer lookup and customer records.
- Weight-based and per-item pricing, discounts, doorstep delivery, express charges and configured GST.
- Server-side price validation and server-calculated totals.
- Required token numbers and daily token uniqueness.
- Concurrency-safe financial-year bill numbers.
- Atomic bill creation, including its items, first payment, history and customer balance changes.
- Cash, UPI, card, bank-transfer and other payment records.
- Idempotency keys for bill and payment retries.
- Order status history and payment history.
- Prices, expenses, daily dashboard and reports.
- Printing, WhatsApp bill sharing and PWA installation.
- Owner-only cloud backup, restore and archive tools.

Offline billing is not enabled. The PWA may open its cached interface without a network connection, but all reads and writes require the Cloudflare API and Supabase to be reachable. Do not create bills while offline.

## Important rollout warning

The existing direct-to-Supabase frontend is incompatible with the security migration below. The migration revokes browser access to business tables. Prepare the Cloudflare Pages project and deploy the PR branch to a preview URL first, including its Preview variables and secrets. Then back up the database, apply the migration, provision the owner staff profile, and validate the preview URL. The old Netlify/direct-Supabase application stops working as soon as the migration is applied. Do not apply the migration until the Cloudflare preview deployment is ready.

## 1. Back up the existing business data

Before changing the database:

1. Open the currently deployed billing application.
2. Go to **Admin settings → Cloud data → Download backup**.
3. Save the JSON backup outside the repository.
4. Also create a Supabase database backup/export from the Supabase project dashboard.
5. Verify that the downloaded JSON includes customers, orders, payments, order history, prices, expenses and settings.

Do not commit business backups or credentials to GitHub.

## 2. Prepare Supabase

Use the existing Supabase project so historical records and IDs remain in place.

### Existing project

Run only:

\`supabase/billing_backend_migration.sql\`

in the Supabase SQL Editor. The migration adds staff profiles, audit records, bill counters and idempotency records; installs transactional billing functions; and revokes direct \`anon\` and \`authenticated\` access to business tables.

If this migration was already applied before the payment-status column was added and the dashboard reports that payments.status is missing, run supabase/payments_status_compatibility_migration.sql once in the Supabase SQL Editor. The compatibility script preserves payment rows, marks existing payments as captured, and is safe to run when the column already exists. It also asks PostgREST to reload its schema cache. Verify the column exists with:

```sql
select column_name, data_type, is_nullable, column_default
from information_schema.columns
where table_schema = 'public'
  and table_name = 'payments'
  and column_name = 'status';
```

The query should return one row. Existing payments are assigned `captured`; no payment amounts or order balances are modified.

### Fresh project

Run these scripts in order:

1. \`supabase/schema.sql\`
2. \`supabase/billing_backend_migration.sql\`
3. Import your current price catalog using \`supabase/price_catalog.sql\`, if the new project does not already contain it.

Do not run the base schema against production as a substitute for the migration. The migration is what installs the protected API operations.

### Create the owner account

1. In Supabase, open **Authentication → Users**.
2. Create the owner's email/password account.
3. Copy that user's UUID.
4. Run the following SQL, replacing the email and display name:

\`\`\`sql
insert into public.staff_users (auth_user_id, display_name, role, is_active)
select id, 'Wash Nest Owner', 'owner', true
from auth.users
where lower(email) = lower('owner@example.com')
on conflict (auth_user_id) do update
set display_name = excluded.display_name,
    role = 'owner',
    is_active = true,
    updated_at = now();
\`\`\`

Create additional Supabase Auth users and insert their records into \`public.staff_users\` with one of these roles:

| Role | Access |
| --- | --- |
| \`owner\` | All billing features, settings, backup and restore |
| \`manager\` | Billing, customers, prices, expenses and reports |
| \`cashier\` | New bills, customers, payments and order lookup |
| \`staff\` | Order lookup and processing status updates |

Only active rows in \`staff_users\` can use the billing API. Deactivate an employee by setting \`is_active = false\`.

The first owner must be provisioned manually in Supabase. Do not expose a public staff-registration endpoint.

## 3. Deploy to Cloudflare Pages Free

Connect the GitHub repository \`patil-manoj/ldy\` to Cloudflare Pages.

In **Workers & Pages → Create → Pages → Connect to Git** configure:

| Setting | Value |
| --- | --- |
| Production branch | \`main\` |
| Root directory | \`washnest/apps/billing/ui\` |
| Build command | \`npm ci && npm run build\` |
| Build output directory | \`dist\` |
| Framework preset | \`Vite\` |

The Pages Functions source is in the \`functions\` directory. The generated \`dist/_routes.json\` limits Function execution to \`/api/*\`; static assets and the React app are served as static assets.

### Frontend build variables

Add these under **Settings → Variables and Secrets** for both **Production** and **Preview** environments. Preview variables are required for the PR branch deployment used during cutover:

| Variable | Value |
| --- | --- |
| \`VITE_SUPABASE_URL\` | Your Supabase project URL |
| \`VITE_SUPABASE_ANON_KEY\` | Supabase publishable key (\`sb_publishable_...\`) or legacy anon key |
| \`VITE_SUPABASE_ADMIN_EMAIL\` | Optional legacy default email; the sign-in screen accepts the staff email |

These \`VITE_\` variables are embedded in the browser build. They must never contain a service-role key.

### Pages Function secrets

Under the Pages project's **Settings → Variables and Secrets → Add**, add the following for both Production and Preview environments. Choose **Encrypt** for the service-role key so it is stored as a secret:

| Secret / variable | Value |
| --- | --- |
| \`SUPABASE_URL\` | Same Supabase project URL |
| \`SUPABASE_ANON_KEY\` | Supabase publishable key (\`sb_publishable_...\`) or legacy anon key |
| \`SUPABASE_SERVICE_ROLE_KEY\` | Supabase Secret API key (\`sb_secret_...\`, recommended) or legacy \`service_role\` JWT |

Mark \`SUPABASE_SERVICE_ROLE_KEY\` as an encrypted secret. The Worker supports both new \`sb_secret_...\` keys (sent only in the \`apikey\` header) and legacy \`service_role\` JWTs (sent as \`apikey\` and Bearer). Never add it to a \`VITE_\` variable, frontend file, GitHub Actions variable, or committed \`.env\` file.

Redeploy after setting the build variables. Pages Function runtime secrets are available to the server-side Function and do not need to be rebuilt into the browser bundle.

### Custom domain

After verifying the generated \`*.pages.dev\` preview, attach \`billing.washnest.in\` in **Custom domains**. Cloudflare will show the DNS record it needs. Keep the public marketing website on its existing hostname.

### Fail mode

The API handles billing and authentication, so choose **Fail closed** for Pages Functions when the Free daily quota is exhausted. This prevents an exhausted Functions quota from silently bypassing backend enforcement. Staff should stop billing and wait for the quota reset or restore service; never fall back to direct browser-to-database writes.

## 4. First production smoke test

Before allowing live billing:

1. Open \`https://billing.washnest.in/api/health\`. It should return \`{"status":"ok","service":"washnest-billing-api"}\`.
2. Open the billing app in a private browser and sign in as the provisioned owner.
3. Confirm an unregistered Supabase user is rejected.
4. Verify customers and prices load.
5. Create a low-value test bill with a unique token number and a small permitted item.
6. Record a partial payment, reload the order, and verify paid/due values and payment history.
7. Verify the same token cannot be reused on the same business date.
8. Verify a cashier cannot open owner settings, alter prices or expenses, or export/restore backups.
9. Download a fresh backup and verify it before deleting any archived order.
10. Test printing and WhatsApp sharing from the deployed HTTPS hostname.

Use a separate Supabase staging project for testing destructive restore/archive operations. Do not use real customer records for initial tests.

## 5. Local development

From `washnest/apps/billing/ui`:

\`\`\`bash
cd washnest/apps/billing/ui
npm ci
npm run build
npx wrangler pages dev dist
\`\`\`

For API requests, run the Pages Functions locally with Wrangler and the Vite output. Configure local-only runtime variables in a private \`.dev.vars\` file in this app directory:

\`\`\`dotenv
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_ANON_KEY=your-public-anon-key
SUPABASE_SERVICE_ROLE_KEY=your-service-role-secret
\`\`\`

Never commit \`.dev.vars\`. Add the Vite \`VITE_\` values to a local \`.env\` file. Then run the app and Pages Functions through Wrangler's Pages development command. Production should use the Cloudflare-hosted build and server-side secrets.

## 6. Cloudflare Free plan considerations

- Pages static asset requests are free and unlimited when \`_routes.json\` excludes static paths from Function invocation.
- Pages Function requests share the Workers Free quota of 100,000 requests per day.
- The Free plan has a 10 ms CPU limit and 50 external subrequests per invocation. Order history is fetched in batches to keep backup requests below this limit for normal single-shop datasets.
- The daily quota resets at midnight UTC.
- Supabase database, bandwidth and project quotas are separate from Cloudflare's limits.

A small single-shop billing workload should fit comfortably when API calls are paginated and static assets do not invoke Functions. Monitor Cloudflare and Supabase usage after launch. The daily Functions quota is the important Cloudflare limit.


## Paytm Wireless EDC POS integration

The billing app supports Paytm's **wireless EDC** flow through the Cloudflare Pages Function. The browser does not connect to the terminal over Bluetooth or local Wi-Fi: the server sends the Sale API request to Paytm, Paytm routes it to the activated terminal, and the billing server reconciles the result through Status Enquiry.

### Paytm activation requirements

Ask Paytm to activate Wireless EDC integration for the terminal and provide the environment-specific credentials:

- Merchant ID (MID)
- Terminal ID (TID), unique to this EDC device
- Channel ID
- 16-byte merchant checksum key
- Staging credentials and production credentials

The Paytm merchant key is a backend-only secret. Do not put it in a `VITE_` variable, React code, Supabase table, GitHub source, or a browser request.

### Apply the POS database migration

After `supabase/billing_backend_migration.sql` has been applied, run:

```text
supabase/paytm_pos_migration.sql
```

This creates the server-only `paytm_pos_transactions` ledger and the status/void reconciliation functions. The core billing schema now includes `payments.status`; this POS migration retains an idempotent column check for older installations. Confirmed EDC reversals are marked `voided` and excluded from dashboard and daily collection totals. Run this migration once per Supabase project after the core billing backend migration. A full billing backup restore truncates and recreates order data, so the POS transaction ledger is intentionally cleared during that operation; retain Paytm settlement records separately for audit.

### Configure Cloudflare Pages

Add these **runtime** variables for both Preview and Production. Start with Paytm staging credentials in Preview. Apply the migration before enabling the POS ledger or sale feature. Keep the ledger enabled until every terminal transaction is final, even when new POS sales are switched off.

| Variable / secret | Value |
| --- | --- |
| `PAYTM_POS_ENABLED` | `true` to allow new terminal sales; set `false` to pause new sales |
| `PAYTM_POS_LEDGER_ENABLED` | `true` after the POS migration; keep true while transactions need reconciliation |
| `PAYTM_POS_ENV` | `staging` for test, `production` only after Paytm go-live approval |
| `PAYTM_POS_MID` | Paytm MID for the selected environment |
| `PAYTM_POS_TID` | TID of the activated EDC terminal |
| `PAYTM_POS_CHANNEL_ID` | Channel ID provided by Paytm |
| `PAYTM_POS_MERCHANT_KEY` | Merchant checksum key; store as an encrypted Cloudflare secret |
| `PAYTM_POS_VERSION` | Optional; defaults to `3.1` |

`PAYTM_POS_ENABLED` controls whether staff can start new terminal sales. `PAYTM_POS_LEDGER_ENABLED` controls whether the billing API reads the Paytm transaction ledger. When pausing the POS integration, set `PAYTM_POS_ENABLED=false` but keep `PAYTM_POS_LEDGER_ENABLED=true` and retain the existing MID, TID, Channel ID and merchant key until every open transaction has been reconciled. Do not remove or rotate the credentials while a sale or void is unresolved.

The database uses a per-bill transaction lock to serialize Paytm sales against manual payments. A confirmed sale is inserted into the payments ledger in the same database transaction as its Paytm status update. A void is claimed before the external API request so repeated clicks cannot send a second void request.

Use the staging MID, TID and key together with `PAYTM_POS_ENV=staging`. Do not mix staging and production credentials. Reconcile every open `initiating`, `accepted`, `pending`, `unknown` or `void_pending` terminal transaction before switching the environment or replacing its credentials. The application selects the Paytm host server-side:

- Staging: `https://securegw-stage.paytmpayments.in`
- Production: `https://securegw-edc.paytmpayments.in`

The Sale, Status Enquiry and Void paths are `/ecr/payment/request`, `/ecr/V2/payment/status` and `/ecr/void`. Only the Cloudflare Function can call these APIs or read the merchant key.

### Billing workflow and reconciliation

1. Choose **PAYTM POS** as the payment method when creating a bill, or select **Paytm POS terminal** from the Record Payment dialog on an existing bill.
2. The backend checks the outstanding bill balance, creates a unique alphanumeric merchant transaction ID, converts rupees to paise, generates the Paytm checksum, and sends the Sale API request.
3. The UI displays the terminal transaction. A Sale API `ACCEPTED` response is only an acknowledgement; it does not mark the bill paid.
4. Status Enquiry runs after 10 seconds and retries at 10-second intervals. Only a verified Paytm status response of `SUCCESS` / `0000` creates the card payment record and updates the bill balance. `PENDING`, `ACCEPTED`, network timeout and unknown states remain unpaid.
5. A successful EDC sale can be voided from the bill on the same India business day. The original payment is marked `voided` and the bill balance is restored only after Status Enquiry with `event=VOID` confirms the void. A Void API acknowledgement by itself does not reverse the bill.

Only one unresolved transaction is allowed per configured TID at a time, matching the terminal's single-active-request behavior. Do not start another terminal payment while the previous one is awaiting reconciliation. Check the Paytm POS transaction panel before asking the customer to retry a payment.

### Test before go-live

- Apply the POS migration in the same Supabase environment used by the Cloudflare Preview deployment.
- Configure Preview with `PAYTM_POS_LEDGER_ENABLED=true`, staging credentials and `PAYTM_POS_ENABLED=true`.
- Make a low-value staging sale. Confirm the terminal displays the request, make the payment, and wait for the billing app to show `success` after status enquiry.
- Test a declined/cancelled transaction and confirm it remains unpaid.
- Test a same-day void and verify the payment history shows `VOIDED`, the amount due is restored, and daily collection totals exclude the voided amount.
- Confirm the POS feature remains disabled in Production until Paytm supplies and activates production credentials.

The integration is implemented against Paytm's published EDC API contract, but it has not been exercised against Wash Nest's live terminal because MID, TID, Channel ID and merchant key are not available in the repository. Complete the staging test with Paytm-provided credentials before enabling the production variable.

Paytm references:
- [Wireless connection overview](https://www.paytmpayments.com/docs/pos-wireless-connection-overview)
- [Wireless sale transaction flow](https://www.paytmpayments.com/docs/pos-wireless-integration-sale-transaction?ref=transactionflow)
- [Sale API](https://www.paytmpayments.com/docs/api/pos-sale-api?ref=poswirelessintegrationapireference)
- [Status Enquiry API](https://www.paytmpayments.com/docs/api/pos-status-enquiry-api?ref=poswirelessintegrationapireference)
- [Void API](https://www.paytmpayments.com/docs/api/pos-void-api?ref=poswirelessintegrationapireference)
- [Checksum implementation](https://www.paytmpayments.com/docs/checksum/)

## Known boundaries

- Paytm POS requires the separate SQL migration and Cloudflare runtime credentials described above. Live staging and production terminal validation still require Paytm-issued MID/TID/Channel ID/merchant key.
- No offline queue or conflict-resolution system is included.
- Paid-order cancellation/deletion is intentionally blocked until a proper refund workflow is implemented. Do not remove this guard by deleting payment history.
- Barcode labels, rack locations, garment photographs, employee invitation UI, automated notifications and formal GST/e-invoice compliance workflows remain future enhancements.
- Daily report net collection is collections less recorded expenses; it is not a complete accounting profit calculation.
- Database restore replaces the business data tables. Test restoration in a separate project before relying on it during an incident.
