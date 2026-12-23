# Social Studio: private Instagram account-connection pilot

This is the next development milestone, not a public launch. Facebook Page
connection, posting, scheduling, metrics, comments and webhooks remain disabled.
The seller's existing Firebase sign-in is unchanged. Only explicitly listed
Firebase Authentication UIDs can start or confirm Instagram connections. A
single confirmed Instagram professional account is supported per test user.

## 1. Isolate storage before deploying anything

In Firebase Console, project `brandnextdoor`, open Firestore Database and add a
**Standard edition** database, ID **social-studio**, in a location suitable for
your project (choose the existing location if available). Select **Production
mode**, not Test mode. A new named database may have additional charges;
do not change the existing (default) database or its rules.

From the repository root (Windows Command Prompt):

```cmd
firebase deploy --only firestore:social-studio --config firebase.social.json --project brandnextdoor
```

Check the CLI output identifies only `social-studio`. In the Firebase console,
switch to that database and verify the rules are exactly deny-all for client
reads/writes. With a disposable test document, explicitly verify unauthenticated
and signed-in client reads and writes are denied. The Admin SDK uses IAM, not
client security rules. Do not proceed with Meta credentials until verified.
The existing default database rules are not touched.

In Google Cloud console > Firestore > TTL, enable a TTL policy on the
`attempts` collection group, field `expiresAt`, for **social-studio** only.
Verify the policy is active. Expiration is checked in application code as well;
TTL is asynchronous and is for cleanup, not authorization. Do not allow any
other feature to write to this database. The Admin SDK named-database API is in
preview: this pilot must not be released to external sellers using that preview
without validating/replacing the database adapter with a supported production API.

## 2. Meta dashboard: select the login configuration

Open your Meta app (ID `1769266224290074`), Instagram > API setup with Unified
login. Keep the app in Development/private testing mode and use a professional
Instagram account available to your app role through your business portfolio.

Register this exact redirect URI in the Unified Login configuration:

```text
https://us-central1-brandnextdoor.cloudfunctions.net/socialOAuthCallback
```

Also register it in Facebook Login for Business's valid OAuth redirect URI
settings if shown. Do not generate a manual access token. Use the **main Meta
app secret**, not the Instagram App Secret. Use a Business Integration System
User token configuration with the Instagram professional account asset type.

Least privilege remains the default: `instagram_basic`, plus
`business_management` / `public_profile` if Meta requires them. For the
existing template configuration `1193410410337969`, the developer has elected
to retain all of its current permissions during private testing. The server
can explicitly opt into exactly these five additional scopes:

- `ads_management`
- `ads_read`
- `instagram_manage_messages`
- `instagram_manage_comments`
- `instagram_content_publish`

Use the flag in step 3 only for your own pilot/test assets. This is broader
access than the connection feature needs: the resulting encrypted token may
actually possess those privileges even though the app never calls advertising,
messaging, comment or publishing APIs. Do not select an ad account or other
unnecessary asset during consent. Unexpected scopes outside the known template
are still rejected. The exception is bound to this exact Meta app and
configuration and disabled by default. Before public rollout, disconnect,
revoke the broad test grants in Meta, and use separately reviewed, minimal
configurations for the actual features. Turning off the flag does not itself
revoke a previously issued token.

References:
- https://developers.facebook.com/documentation/facebook-login/facebook-login-for-business
- https://developers.facebook.com/documentation/facebook-login/guides/advanced/manual-flow
- https://developers.facebook.com/docs/graph-api/reference/user/assigned_instagram_accounts/
- https://firebase.google.com/docs/firestore/manage-databases

## 3. Local configuration (do not commit secrets)

Use a supported Node.js 22 runtime locally and a current Firebase CLI. The
functions package now targets Node.js 22, because Node.js 20 is decommissioned
for new Firebase deployments. Existing deployed functions are not migrated by
this source change; use the targeted deployment below for Social Studio and
plan a separate tested migration for any other existing Node.js 20 functions.
Do not force audit upgrades or broadly redeploy existing functions to fix this
runtime error.

Pull the branch and prepare the app:

```cmd
git checkout feature/buyer-order-flow
git pull origin feature/buyer-order-flow
flutter pub get
flutter analyze
cd functions
npm install
node --test test/social.test.js
cd ..
```

`flutter pub get` will update the lockfile for the new browser-launch package;
review the generated lockfile instead of hand-editing it. Tests are mocked,
not a real Meta or Firestore integration.

In `functions/.env.brandnextdoor` (create if absent; preserve other entries),
set the following non-secret configuration values. Replace the UID placeholder
with the Firebase Authentication **UID**, not an email or seller brand ID.
Keep the file local.

```dotenv
SOCIAL_PILOT_UIDS=YOUR_EXISTING_TEST_FIREBASE_UID
SOCIAL_META_APP_ID=1769266224290074
SOCIAL_META_CONFIG_ID=1193410410337969
SOCIAL_ALLOW_TEMPLATE_SCOPES=true
```

The last flag explicitly opts into the existing broader template for this
private pilot only. If you created a new minimal configuration, use its ID
instead and set the flag to `false`. Multiple UIDs can be comma-separated;
keep the list small. An empty list disables connection.

Set the brand-new Secret Manager secrets from the repo root:

```cmd
firebase functions:secrets:set SOCIAL_META_APP_SECRET --project brandnextdoor
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
firebase functions:secrets:set SOCIAL_TOKEN_KEY --project brandnextdoor
```

Enter the main Meta app secret in the first prompt and paste the generated
random key in the second. Do not send either value in chat, commit them, or
reuse the OpenAI secret. Keep the encryption key stable for the duration
of the pilot. A future rotation must explicitly migrate or delete/reconnect
stored credentials, not simply destroy the current key.

## 4. Deploy only the five NEW functions after security sign-off

Before deployment, verify your own local branch includes any local changes
you need to retain, the named database and TTL rules are in effect, the
redirect URI and permissions are correct, and the allowlist contains only test
accounts. Validate in a separate non-production project/emulator if available
(the hardcoded production callback is only for this project's controlled pilot).

Check existing function list and capture baseline app health:

```cmd
firebase functions:list --project brandnextdoor
```

Ensure these five names are new, then deploy only these functions:

```cmd
firebase deploy --only functions:startSocialConnection,functions:socialOAuthCallback,functions:getSocialAccounts,functions:confirmSocialConnection,functions:disconnectSocialAccount --project brandnextdoor
```

Do not run a broad functions deployment, deploy default Firestore rules, or
rotate the OpenAI key. This is additive; the targeted deploy should not
redeploy existing functions. No absolute zero-downtime guarantee: monitor
existing marketplace, orders, and AI Credits after deployment.

Ensure the callback function is reachable via HTTPS at the exact registered
URI. A GET without query parameters should return a safe invalid-request
message, not disclose any data. The other endpoints are callable endpoints
and require Firebase Authentication. Enable pilot only after security checks.

## 5. Android phone smoke test

1. Connect to Wi-Fi, run the updated Flutter app via USB and sign in using the
   allowlisted seller account. Go to Seller Dashboard > AI Social Studio.
2. Tap Connect beside Instagram, finish Meta consent in the browser, then
   return to Brand Next Door. Refresh if needed. Select and explicitly confirm
   the Instagram account. No post should be published.
3. Restart the app and check the username remains connected. Disconnect,
   refresh and check it is no longer shown. The app removes its stored token
   and outstanding login attempt; this does **not** revoke Meta's business
   integration. Remove access in Meta Business Settings if needed.
4. Cancel the consent screen, reopen a used or expired login link, test a
   wrong Firebase user, and turn Wi-Fi off before refreshing. All should
   fail safely without exposing technical errors, tokens, or another user's
   accounts. Test a non-allowlisted user: Connect must not be shown.
5. Repeat existing marketplace and AI-wallet smoke tests. Do not change
   the existing app's production rules during this pilot.

## 6. Known limitations and go/no-go

- OAuth flow, state/cookie replay rejection, UID isolation, scope validation, and
  token encryption have local stubbed tests. Real transactions, rule enforcement,
  Meta configuration and device UI have **not** been tested here.
- Token discovery uses Meta Graph API v26.0, `/me/assigned_instagram_accounts`.
  Verify the returned token type, scopes and account edge against this new
  Unified Login configuration in the real pilot. The backend deliberately
  fails closed on unknown scopes or errors. The known template exception is
  explicit and applies only to the private allowlisted pilot; it never enables
  advertising, messaging, commenting or publication actions.
- The database is private and tokens are AES-256-GCM encrypted with a server-only
  key. Pending encrypted credentials expire; confirmed credentials remain until
  disconnect or operator cleanup. The server does not print Meta responses,
  tokens or codes. Platform request logs may still record OAuth query strings;
  restrict Cloud Logging access and review retention/exports before enabling.
- App Check is not enforced in this pilot because development Android clients
  previously lacked a provider. Firebase auth plus a server allowlist is
  mandatory. Enable and test App Check, rate limiting, operational alerting,
  provider-side revocation/deauthorization and data-deletion callbacks, and
  production-supported secure storage before public rollout. Never trust seller
  role fields in writable client documents.
- Removing a UID from the allowlist blocks new connections; disconnect the test
  account first and clean up any credentials through the operator if necessary.
  Disabling the pilot must not leave abandoned credentials.
- Meta App Review/Advanced Access and any required business verification are
  separate prerequisites to onboard sellers outside app roles. Facebook Pages,
  publishing, engagement metrics and AI-assisted scheduling will be separate
  reviewed milestones.
