# Social Studio — Facebook Page connection pilot

This is an additive, private connection milestone. It does not publish to
Facebook, read comments/insights, or connect a personal Facebook timeline.
Instagram publishing, drafts, AI usage, and the default Firestore database
are unchanged. Facebook requires a separate login configuration and Page
access; an existing Instagram token cannot be used for this connection.

## 1. Meta developer dashboard

1. Open the existing Brand Next Door Meta app (1769266224290074).
   Keep development mode/private testers and the existing Instagram
   Unified Login configuration untouched.
2. Add/select the Facebook Page management use case or Facebook Login for
   Business product, depending on which options Meta makes available.
   In Facebook Login for Business > Configurations, create a NEW configuration
   for Facebook Pages using **User access token** (not the Instagram
   system-user access token configuration). Select Facebook Page access if
   the UI asks for assets. Use a Page you manage and only your own test assets.
3. Request `pages_show_list`, `pages_read_engagement`, and
   `pages_manage_posts`. The latter two prepare for the next Page-publishing
   milestone; this connection code only reads Page metadata. Do not add
   ads, messages or Instagram permissions. Meta may include public_profile
   and business_management; no other scopes are accepted by this pilot.
4. Register this exact valid OAuth redirect URL:

   https://us-central1-brandnextdoor.cloudfunctions.net/facebookPageOAuthCallback

5. Copy the new configuration ID (not the app ID). If the dashboard does not
   offer a user-token Page configuration, stop and inspect the available
   configuration/permissions rather than changing the working Instagram setup.

Useful official Meta documentation:
- https://developers.facebook.com/documentation/facebook-login/facebook-login-for-business
- https://developers.facebook.com/docs/pages-api/
- https://developers.facebook.com/docs/graph-api/reference/user/accounts/

The implementation expects a User token and uses /me/accounts to obtain
Page tokens for Pages with a content-management task. It has not yet been
validated against a real Meta response for this app. Public seller access
requires the appropriate Meta advanced access/review and other requirements
shown by Meta for the app; don't switch the app live to bypass testing.

## 2. Firebase setup

Use the existing `social-studio` named database and existing deny-all client
rules. Do not create another database, collection, or test document by hand.
The server creates facebookPageSessions, facebookPageAttempts and
facebookPageConnections as required. In Google Cloud Firestore TTL, add an
expiry policy for collection group `facebookPageAttempts`, timestamp field
`expiresAt`, offset 0, in `social-studio` only. Existing `attempts` TTL remains.
The new attempt TTL is checked by code even if asynchronous cleanup is delayed.

Reuse the existing `SOCIAL_META_APP_SECRET` and `SOCIAL_TOKEN_KEY` secrets
from the same Meta app: do not rotate or recreate them. In the local
`functions/.env.brandnextdoor` append/update these two non-secret settings
(do not duplicate names or overwrite the Instagram configuration):

```dotenv
FB_PAGE_PILOT_ENABLED=true
FB_PAGE_META_CONFIG_ID=YOUR_NEW_FACEBOOK_CONFIGURATION_ID
```

Keep the existing `SOCIAL_PILOT_UIDS` unchanged. Only allowlisted UIDs
can connect. The default flag is false. Make sure the new configuration ID
is distinct from SOCIAL_META_CONFIG_ID.

## 3. Test and deploy only the new functions

From the repository root, in Windows Command Prompt:

```cmd
git checkout feature/buyer-order-flow
git pull origin feature/buyer-order-flow
cd functions
node --test test/facebook_page.test.js
node --test test/*.test.js
cd ..
firebase deploy --only functions:startFacebookPageConnection,functions:facebookPageOAuthCallback,functions:getFacebookPageAccounts,functions:confirmFacebookPageConnection,functions:disconnectFacebookPageAccount --project brandnextdoor
flutter pub get
flutter analyze
flutter run
```

Use Node 22 and a compatible Firebase CLI. Do not deploy all functions or
alter existing rules, existing secrets, or Instagram configuration for this
milestone. An additive targeted deployment avoids intentional disruption of
the existing Instagram functionality; live availability cannot be guaranteed.

## 4. Physical-device acceptance

- Use an allowlisted, signed-in seller with network connectivity.
- Open AI Social Studio; tap Facebook Page > Connect. Log in in the browser,
  grant access to your own test Page and return to the app.
- Tap Refresh Facebook if the Page list does not appear automatically.
  Select/confirm the correct Page; only its name and ID are exposed to the
  app, never the Page access token.
- Verify the connected Page survives navigation/reopening the app and
  Instagram remains connected and still successfully publishes.
- Disconnect Facebook, reconnect, and cancel a login. Check no unintended
  connection changes. Test an unauthorized account, bad network and an
  expired/previously-used browser link.
- Do not expect a Facebook publishing button yet. This step validates the
  OAuth model before adding explicit Page post preview/approval, one-time
  publishing requests, quotas and verified engagement.

If connecting fails, check that the chosen Page has content-management
permissions, the configuration is the new user-token configuration, the
redirect URI matches and the Meta app role has access. Use
`firebase functions:log --only facebookPageOAuthCallback --project brandnextdoor`
without sharing any authorization codes, tokens or secrets. The callback
returns generic errors and does not log credentials.

To disable the new pilot, set FB_PAGE_PILOT_ENABLED=false and redeploy only
the five Facebook functions; disconnect/revoke Meta permissions if needed.
Disabling the pilot does not itself revoke saved tokens.

## Validation and remaining gates

Node-only mocked tests cover allowlist/feature flag, distinct configuration,
login state and browser cookie, expiry, replay, cancellation, scope/type and
asset filtering, cross-user access, Page-bound authenticated encryption,
confirm/disconnect and preservation of Instagram connection data. These are
not emulator or live cloud tests. Flutter analysis and device validation must
run locally before publishing changes. Require Page-token identity/permission
and expiry checks before any future write API calls; never publish with a
stale consent, and never auto-retry an uncertain publication.
