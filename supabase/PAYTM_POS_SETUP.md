# Paytm POS integration setup

The billing UI sends UPI collections to the configured Paytm POS terminal. The order is only marked paid after the server verifies a successful Paytm ECR Status Enquiry response and settles the payment through the database function.

## 1. Apply the database migration

Run `supabase/paytm_pos.sql` in the Supabase SQL Editor for the Wash Nest project. This creates the private POS transaction ledger and the idempotent settlement function. Do not add public or authenticated RLS policies to `paytm_pos_transactions`.

## 2. Configure Supabase Function secrets

Set these secrets in the Supabase project (never put them in Vite environment variables or commit them):

- `PAYTM_MID`: Paytm merchant ID.
- `PAYTM_TID`: terminal ID provisioned for Wireless ECR.
- `PAYTM_CHANNEL_ID`: channel ID supplied by Paytm.
- `PAYTM_MERCHANT_KEY`: merchant checksum key.
- `PAYTM_ENV`: `staging` for certification/testing or `production` after Paytm enables the terminal.
- `PAYTM_POS_ALLOWED_ORIGIN`: optional exact billing app origin, for example the deployed billing domain.

The function uses the Paytm staging gateway by default. Production uses `https://securegw.paytm.in`. If Paytm supplies a terminal-specific gateway URL, set `PAYTM_BASE_URL` to that exact base URL.

Example CLI command (replace placeholders locally; do not commit the values):

```sh
supabase secrets set PAYTM_MID="..." PAYTM_TID="..." PAYTM_CHANNEL_ID="..." PAYTM_MERCHANT_KEY="..." PAYTM_ENV="staging"
```

Supabase provides `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` to Edge Functions automatically.

## 3. Deploy the Edge Functions

From the repository root, after linking the correct Supabase project:

```sh
supabase link --project-ref YOUR_PROJECT_REF
supabase functions deploy paytm-pos-sale
supabase functions deploy paytm-pos-status
```

Keep JWT verification enabled. Both functions additionally require a valid signed-in Supabase user. The app's admin login must be configured and active on the billing device.

## 4. Paytm terminal provisioning

Ask Paytm to confirm that the terminal is activated for Wireless ECR and supports:
- ECR Sale Request API at `/ecr/payment/request`.
- Status Enquiry API at `/ecr/V2/payment/status`.
- QR payment selection through `merchantExtendedInfo.paymentMode = "QR"`.
- Automatic acceptance through `merchantExtendedInfo.autoAccept = "True"`, if supported by the terminal profile.

The sale request uses paise in `transactionAmount`. A Paytm sale response with accepted/pending status is not treated as a successful payment. Only a signature-verified Status Enquiry result with `resultInfo.resultStatus = "S"` records the payment in Wash Nest.

## 5. Test sequence

1. Use Paytm staging credentials and the staging terminal profile first.
2. Create a low-value UPI bill while signed in to the billing app.
3. Confirm the POS displays the matching amount and QR.
4. Complete the scan and payment.
5. Confirm the order changes to paid/partial only after Status Enquiry reports success.
6. Test customer cancellation, timeout, failed payment, partial payment, and repeated status checks.
7. Move to production credentials only after Paytm confirms the production ECR endpoint and terminal provisioning.

If the terminal request times out, the transaction remains pending and the app checks its status before allowing a duplicate request. A pending/unknown payment must never be manually marked paid merely because the terminal displayed a QR.

## Important implementation note

The API is configured to request QR mode and automatic acceptance. Whether the QR appears without a terminal-side confirmation screen is controlled by Paytm's ECR profile and terminal firmware; Paytm must enable/confirm that behavior for this TID.
