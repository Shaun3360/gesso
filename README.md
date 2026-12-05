# Gesso

Gesso lets visitors discover the private layer behind a physical artwork. A visitor scans a QR/NFC tag, sees the artwork and its USD reference price, pays through the configured checkout, then unlocks the artist's voice note, process images, video and optional soundtrack. A buyer does not need a Gesso account. A collector can optionally save a cloud collection by email after unlocking an artwork.

## Stack

- Node.js + Express
- PostgreSQL
- Supabase Storage
- Paystack (South African merchant checkout in ZAR)
- Resend (artist sign-in links and collector collection links)
- Vanilla HTML, CSS and JavaScript

## Run locally

1. Install Node.js 22 or newer (the current Supabase SDK dependency requires Node 22+).
2. Run `npm install`.
3. Copy `.env.example` to `.env` and fill in the services you want to test.
4. Create a PostgreSQL database and set `DATABASE_URL`. The server creates the application tables and adds the collector/payment tables on startup.
5. Create a Supabase Storage bucket named `artwork-media`. Configure it as **PRIVATE** before using real artwork media. Set `SUPABASE_URL` and the server-side service-role key in `SUPABASE_KEY`. Do not put this key in frontend JavaScript.
6. Configure `RESEND_API_KEY` and a verified sender in `RESEND_FROM_EMAIL` to deliver artist sign-in and collector-save links.
7. Add a Paystack test secret key to `PAYSTACK_SECRET_KEY`.
8. Run `npm run dev` and open `http://localhost:3000`.

Static pages can be served without credentials, but database-backed features require a working PostgreSQL database. Uploads require Supabase. Email-link authentication requires Resend in production. Payments require Paystack.

## Render / production configuration

Set these environment variables in Render (or your hosting provider):

- `NODE_ENV=production`
- `APP_URL=https://your-public-domain` (no trailing slash)
- `DATABASE_URL`
- `SUPABASE_URL`
- `SUPABASE_KEY` (server-side Supabase service-role key)
- `PAYSTACK_SECRET_KEY`
- `RESEND_API_KEY`
- `RESEND_FROM_EMAIL`
- `ADMIN_PASSWORD` (long, unique secret)

Set the Paystack webhook URL to `https://your-public-domain/api/paystack/webhook`. The webhook signature is verified server-side. Use the Paystack test key and a test webhook before enabling live payments.

### Supabase media privacy (required)

The `artwork-media` bucket must be PRIVATE. The server stores object paths and issues short-lived signed URLs only after the relevant access check. The cover artwork is returned as a signed URL for public display; voice notes, process images, music and video are only returned by the protected private-artwork endpoint. If this bucket has previously been public, make it private and check any old public links separately: changing the bucket setting does not make already copied files or external copies private.

### Email sender

Verify the sending domain in Resend and use an address on that domain for `RESEND_FROM_EMAIL`. In local development without Resend, the server logs sign-in/collection links to the terminal. Production does not expose those links in API responses.

## Pricing and payment model

- Artists enter the artwork unlock price in whole USD dollars. The source database currently stores `works.price` as an integer, so fractional USD prices are not supported in this pass.
- South African Paystack transactions are initialized in ZAR. Gesso fetches the latest USD/ZAR reference rate from Frankfurter, saves the rate and rate date against the pending payment, rounds the charge to ZAR cents, and sends that ZAR amount to Paystack.
- The artwork page displays the USD reference price and a Rand estimate before checkout. Paystack confirms the final transaction amount. An international card issuer may apply its own conversion or fees when the cardholder's billing currency differs.
- Paystack requires an email address to initialize a transaction. This is used as the payment receipt/customer email; it does not create a Gesso buyer account. The optional collector email is a separate, later step for saving the collection.
- The dashboard reports verified paid transactions, gross ZAR volume, Paystack-reported processing fees, a 15% Gesso allocation and an 85% artist allocation. The 85/15 split is currently shown against gross paid value **before** payment processing fees. The interface explicitly labels these as allocation figures, not payouts. The final rule for who absorbs processing fees must be decided before public launch.
- Automatic artist payouts are not implemented. These figures do not mean money has been transferred to artists.

## Existing database and migration notes

The server preserves the original `artists`, `works` and `collectors` tables and adds the payment, artist session, collector access and magic-link tables. It also adds `favourite_ids` and `notes` to `collectors`.

The new payment ledger begins recording verified payments from the point this version is deployed. Historical `works.unlocks` and `works.earnings` values are not imported into the verified payment ledger, because those legacy counters cannot prove that a payment was completed. Existing artists will need to request a fresh email sign-in link because the authentication mechanism has changed to verified, expiring links.

Back up the production database before deploying schema changes. Test the migration against a staging copy first.

## QR tags and physical fulfilment

The artist dashboard creates a QR code that opens `/index.html?id=ARTWORK_ID`, which is the artwork's public unlock page. An artist can print that QR code or use its URL when programming an NFC tag. Physical tag ordering and fulfilment are not connected yet; the store page now explains this instead of accepting an order it cannot fulfil.

## Collector collection

After an artwork is unlocked, it can be added to the visitor's local collection. The visitor can favourite artworks and add private notes. They can optionally email themselves a private collection link; recovering that link restores their cloud collection and grants access to the artworks in that collection. The collection page uses genuine unlocked artworks for its progress milestones—no fabricated activity counts.

## Security and operational notes

- Never commit `.env`, production credentials, database exports, or real customer information.
- Rotate credentials that were previously included in an archive or shared outside your deployment environment.
- Keep the Supabase service-role key and Paystack secret exclusively on the server.
- This version uses a small in-memory rate limiter. It is suitable only as a basic first layer; use a shared Redis-backed limiter before scaling to multiple application instances.
- Uploaded files have size/count limits and basic MIME-type checks. For a high-volume production launch, add file-content scanning, stricter media validation, storage lifecycle cleanup and monitoring.
- The `POST /api/works/:id/unlock` endpoint intentionally returns `410 Gone`; unlocking must use verified Paystack checkout.
- Test the full flow in Paystack test mode: initialize, cancel, successful callback, webhook, duplicate webhook, private media access, collector save and collection recovery.

## Current scope / not yet implemented

- Automatic artist payouts and payout onboarding.
- Live physical NFC/QR tag ordering and fulfilment.
- Apple Pay as a custom on-site button. Eligible payment methods depend on the merchant's Paystack account, provider configuration, supported device/browser and domain verification.
- Fractional USD pricing, currency selection by visitor country, local payment providers outside South Africa, and local-currency settlement in other countries.
- Production-grade shared rate limiting, moderation queue, and central audit/monitoring.
