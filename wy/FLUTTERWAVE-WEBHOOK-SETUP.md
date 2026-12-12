# WyBuild Flutterwave v4 webhook

The billing webhook is implemented at:

`https://wybuild-black.vercel.app/api/billing/webhook`

Configure this exact URL in the Flutterwave dashboard for the production account used by WyBuild.

## Required Vercel environment variables

- `FLW_CLIENT_ID`
- `FLW_CLIENT_SECRET`
- `FLW_ENCRYPTION_KEY`
- `FLW_SECRET_HASH`
- `FLW_V4_BASE_URL=https://f4bexperience.flutterwave.com`
- `APP_URL=https://wybuild-black.vercel.app`
- `FIREBASE_SERVICE_ACCOUNT_JSON` (Firestore storage; project ID is read from the JSON)

`FLW_SECRET_HASH` must exactly match the secret hash configured in Flutterwave. Do not put it in frontend code.

## What happens after Flutterwave calls the webhook

1. The webhook signature is verified with `FLW_SECRET_HASH`.
2. WyBuild does **not** trust the amount/status/customer from the webhook body.
3. WyBuild retrieves the charge directly from Flutterwave v4 using the charge ID.
4. The returned charge must be `succeeded`.
5. Its reference must match a pending WyBuild transaction.
6. The amount and currency must match the pending checkout.
7. Customer/payment-method ownership is checked.
8. The subscription is activated and stored server-side.
9. The operation is idempotent, so duplicate webhook deliveries do not create duplicate subscriptions.

The browser callback and `/api/billing/status` remain reconciliation fallbacks for WyBuild subscriptions. Payments for the connected apps (PotHub and its WyteLab/Codelab credits, and DFox) are granted only after this webhook forwards an authoritative successful charge. Verified terminal failures are forwarded only to mark the order rejected (never to grant anything). Any downstream forwarding failure returns HTTP 500 so Flutterwave can retry. References from any other app are acknowledged and ignored.

## Important

After deploying, make one small sandbox/test payment and confirm the Vercel function log contains no `Invalid signature` or `Flutterwave webhook reconciliation failed` errors. Do not paste secret keys into the repository.


## WyBuild one-time AI credit packs

New WyBuild purchases use the same Flutterwave v4 webhook but are non-recurring. The server identifies `wbc-...` references, fetches the authoritative charge from Flutterwave, validates the stored pack amount/currency/customer and grants the matching credits idempotently. Do not use browser callback data as proof of payment. The old subscription checkout is disabled and the scheduled renewal handler no longer creates recurring charges.


## PotHub credit-pack payments (shared webhook)

Keep Flutterwave's registered webhook URL unchanged:

`https://wybuild-black.vercel.app/api/billing/webhook`

WyBuild now recognizes PotHub references in the form `kh` followed by 32 hexadecimal characters. It verifies the charge directly through Flutterwave v4, then forwards only the verified charge ID, reference, status, amount, and currency to PotHub over HTTPS. PotHub checks the shared secret, matches the reference to its pending `credit_orders` row, verifies exact amount/currency/status, and uses its idempotent credit ledger before marking the order paid.

Configure these variables in **WyBuild's Vercel project**:
- `POTHUB_PAYMENT_CONFIRM_URL=https://YOUR-POTHUB-DOMAIN/api/billing/wybuild-confirmation`
- `POTHUB_WEBHOOK_SHARED_SECRET=<long random secret>`

Configure this variable in **PotHub's Vercel project**:
- `WYBUILD_WEBHOOK_SHARED_SECRET=<the exact same random secret>`

Use a randomly generated secret of at least 32 characters and keep it server-side in both projects. Do not put it in client-side `NEXT_PUBLIC_*` variables. The PotHub API must be deployed and publicly reachable over HTTPS. Do not register PotHub's own Flutterwave webhook URL in Flutterwave; the single registered endpoint remains WyBuild. Failed downstream forwarding returns a retryable HTTP 500 from WyBuild so Flutterwave can retry. Duplicate delivery cannot grant the same purchase twice.


## DFox Pro payments (shared webhook)

Keep Flutterwave's registered webhook URL unchanged:

`https://wybuild-black.vercel.app/api/billing/webhook`

WyBuild recognizes DFox references in the form `dfox_` followed by 8-100 letters, digits or dashes (the DFox server creates them at checkout). It verifies the charge directly through Flutterwave v4 (the webhook body is never trusted), then forwards only the verified charge ID, reference, status, amount, currency and customer email to DFox over HTTPS, as `POST` with header `X-WyBuild-Webhook-Secret`:

- `{"source":"wybuild-flutterwave-v4","action":"lookup","reference":"dfox_..."}` for reference-only webhook events. DFox answers `{providerChargeId}` (or null). This is read-only; WyBuild still fetches that charge from Flutterwave itself.
- `{"source":"wybuild-flutterwave-v4","action":"settle","id","reference","status","amount","currency","customerEmail"}` once the charge is `succeeded` or has failed for good (`failed`, `cancelled`, `canceled`, `declined`, `expired`, `rejected`, `voided`). Pending charges are not forwarded.

DFox must then match the reference to its own pending order (uid, plan, exact NGN amount and currency), extend `entitlements/{uid}` idempotently, and answer `2xx`. Any non-2xx makes WyBuild return HTTP 500 so Flutterwave retries.

Configure these in **WyBuild's Vercel project**:
- `DFOX_PAYMENT_CONFIRM_URL=https://YOUR-DFOX-DOMAIN/api/billing/wybuild-confirmation`
- `DFOX_WEBHOOK_SHARED_SECRET=<long random secret, 32+ characters>`

Set the exact same secret in **DFox's** server as `WYBUILD_WEBHOOK_SHARED_SECRET`. Do not register a second Flutterwave webhook for DFox. If the DFox variables are missing, a DFox payment makes the webhook return HTTP 500 (retryable) instead of being silently dropped.
