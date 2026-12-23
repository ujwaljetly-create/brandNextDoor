# Brand Next Door — payment architecture and rollout

Status: design only; no live payments, checkout, seller payout accounts,
store products, wallet mutations or payment secrets are introduced by this
milestone. Finish and validate the Facebook Page pilot before adding the
payment flows. Protect the existing ordering and wallet experiences.

## Two fundamentally different purchases

| Purchase | Proposed mechanism | Recipient |
| --- | --- | --- |
| Local physical products and in-person services | Stripe Connect marketplace checkout | Seller's connected payout account; platform fee if approved |
| AI credits for digital in-app features | Google Play Billing consumable in Android; StoreKit consumable in iOS | Brand Next Door via the relevant app store |

Do not use Google Play Billing for physical goods/services and do not use
Stripe to sell AI credits inside the apps by default. Some regions/programs
have exceptions; review current applicable terms before any alternative.
Restrict marketplace pilot to physical goods/services consumed outside the app.
Review digital offerings separately. AI credits are nontransferable and
not redeemable as money; seller proceeds are never an AI wallet balance.

## Phase A — marketplace payments

1. Confirm the launch geography (proposed Canada/CAD only), business and
   payment-provider eligibility, permitted seller categories, tax, refunds
   and marketplace/platform responsibilities. User has a Play developer
   account but has not yet confirmed a Stripe account or business registration.
   Review legal/accounting obligations with appropriate local professionals.
2. Create a Stripe **test environment** with Connect and hosted seller
   onboarding. Sellers enter identity and banking data directly with Stripe.
   The app stores only a private mapping of authenticated seller UID to
   connected account ID and capability/verification status. No card data,
   identities, or bank details in Firestore. Never let clients set the
   connected account or payment capability state.
3. Extend the existing trusted order functions (`functions/orders.js`).
   `createTrustedOrder` calculates a price from the listing; upgrade the
   pay-enabled flow to immutable integer minor units, explicit currency, fee,
   tax/delivery and total, validated ownership, inventory/price expiry and
   one active checkout reservation per order. Existing orders without payment
   state remain legacy; never assume those were paid. Do not derive the
   charged amount, Stripe recipient or commission from client data.
4. Prefer **seller accepts first, then buyer pays**, as the current seller
   workflow already supports acceptance/rejection. Add a separate payment
   state (unpaid, pending, paid, failed, refunded, disputed) and enforce
   allowed fulfillment transitions server-side for pay-enabled orders.
   Lock cancellation/payment races, expire stale unpaid orders and release
   inventory; notify both parties. Confirm this sequencing with the user
   before implementing; preserve current order flow outside the pilot.
5. Select Stripe Connect charge model after confirming merchant of record,
   settlement, dispute/refund liability and fees. Destination charges can
   split a transaction but debit the platform for certain costs; direct
   charges or other models may have different responsibilities. Do not
   implement a held-funds/escrow feature without provider and legal review.
   Use Stripe's supported checkout UI with card and supported wallet methods
   (Google Pay on Android, Apple Pay on iOS). The selected charge model
   must match connected-account capabilities, currency and jurisdiction.
6. Create payment objects server-side with idempotency keys. Verify signed
   Stripe webhooks against the raw request body and the correct sandbox/live
   secret and expected Stripe account, amount, currency and order mapping.
   Only verified authoritative provider status updates paid/refunded status.
   Implement dedupe, transactional state updates, retries/reconciliation for
   interrupted jobs, refund/dispute handling and seller payout/status view.
   Never mark paid because an app returned from checkout.
7. Test with Stripe test accounts and card fixtures only: failed/canceled/
   asynchronous payments, 3DS, duplicate or out-of-order webhook, device
   restart, refund, dispute, seller not onboarded, mismatched amount/currency,
   disabled seller, concurrent checkout, order acceptance and fulfillment.
   Review production activation separately; enable only selected users
   using a private server-side switch.

## Phase B — AI credits (Android first)

1. First consolidate Social Studio's separate private pilot allowances with
   the existing server-controlled default-database `ai_wallets/{uid}` and its
   ledger. No double billing or cross-feature silent deduction. Balance and
   the authoritative reservation/ledger must share a transaction in the same
   database; if social job metadata remains in the named database use an
   idempotent recoverable operation between databases, not an assumed
   multi-database transaction. Preserve existing purchased/test/trial
   balances, free-logo policy and historical usage; maintain pilot cost caps.
2. Review measured OpenAI costs per generation (including images), platform
   fees, taxes and currency before choosing pack size or pricing. For example,
   50/100/250/500 credit packs are candidates, not commitments.
3. In Play Console prepare the app record, permanent package identity,
   production signing, merchant/payments profile and any verification/testing
   requirements. Check current identity: repository's Android ID is
   `com.example.brand_next_door`; current release signing needs review.
   Finalize identity/signing before Play publishing; don't create products
   for a disposable application ID. Create consumable one-time products only
   when configuration is ready. Fetch localized price from Play Billing.
4. Flutter purchase UI calls native billing (e.g. in_app_purchase) with
   approved product IDs. The app sends purchase proof to the server; server
   verifies app identity, product, purchase state, environment and ownership
   using Google Play Developer API. Map approved SKU to credits on the server.
   Deduplicate the purchase token in a server-only ledger transaction with
   the wallet grant; implement consume/acknowledge and recovery only after
   durable entitlement, observing store deadlines. Pending/canceled/unverified
   purchases grant nothing. Protect raw purchase proofs; bind them to the
   authenticated purchaser, never allow a replay by a different UID.
5. Implement support for interrupted purchase fulfillment, duplicate events,
   refund/revocation reconciliation, safe handling of already-spent refunded
   credits, credit purchase history and friendly error messages. Record test
   purchase IDs separately from live. No direct client credit writes or
   manually granted purchased credits.
6. Use Play Console internal testing and license testers on Android. Validate
   store purchase/cancel/pending/refund, offline return, replay and lost
   network, concurrent generation, exact wallet history and trial.
7. Later implement iOS StoreKit consumables and App Store Server API
   verification/notifications for the same wallet using distinct provider
   transaction IDs, with App Store Connect agreements and sandbox tests.
   Review store policy and entitlements again before iOS release.

## Shared go-live gates

- Test mode only until explicit production approval; use separate credentials,
  server-side flags and least-privilege service IAM; no secrets in source.
- Client-deny rules for payment state, purchase ledger, provider refs, wallet
  writes. Verify App Check in monitor/test mode then enforce appropriately
  for sensitive callables after all supported clients are configured. Existing
  app's observed App Check warning is not production readiness.
- Automated unit, transaction/concurrency, emulator rules, provider sandbox,
  Android physical-device and regression tests; alerting and reconciliation,
  incident/support and rollback runbook. No broad deployment for rollout.
- Update privacy policy, terms, seller onboarding, refunds and user-facing
  pricing, and landing page/app store links before public release.

Official references reviewed for this design:
- Stripe Connect marketplace: https://docs.stripe.com/connect/marketplace
- Stripe destination charges: https://docs.stripe.com/connect/destination-charges
- Google Play payment policy: https://support.google.com/googleplay/android-developer/answer/9858738
- Google Play product setup: https://support.google.com/googleplay/android-developer/answer/1153481
- Apple App Review Guidelines (3.1): https://developer.apple.com/app-store/review/guidelines/
