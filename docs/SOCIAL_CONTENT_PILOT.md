# Social Studio — private caption and draft pilot

This is an additive milestone after the working private Instagram connection.
It creates editable AI captions and up to five hashtags; sellers can also write,
copy, save, reopen, update and delete drafts. Saved drafts belong to the signed-in
Firebase UID and survive app restarts. It does not post to Meta, generate images,
schedule content, collect engagement, charge AI credits, or change the wallet.

## Before enabling

- Keep the existing Instagram account connected; no Meta configuration changes
  or new Meta permissions are required.
- Keep the existing Firebase project `brandnextdoor`, named Firestore database
  `social-studio` and deny-all client rules. Do not create collections manually.
  Verify direct signed-in and signed-out client access is denied. The default
  database and existing AI wallet rules are unaffected.
- Keep the existing `SOCIAL_PILOT_UIDS` allowlist in
  `functions/.env.brandnextdoor`. Confirm it contains only your private test UIDs.
- The caption function now uses a dedicated Firebase Secret Manager secret
  `SOCIAL_OPENAI_API_KEY`, separate from the existing wallet's `OPENAI_API_KEY`.
  Use a new OpenAI project API key; do not change the wallet's secret, paste a
  key into Flutter, or commit any key.
- Keep the app private. The named database Admin SDK API is preview; App Check,
  production IAM and existing AI-wallet rules still require review before
  enabling broad seller access. Do not use placeholder website details for any
  public Meta review or production asset information.
- Existing AI wallets are deliberately not used for this pilot. No wallet
  balance changes. A separate server-enforced lifetime limit of 10 provider
  attempts per UID and 30 across the project protects the small pilot. Failed
  provider attempts count, as they could still incur charges. These are hard
  cumulative limits, not monthly credits, and are not reset on draft deletion.
  A lost response can be retried with the same request ID in the open editor;
  the backend replays completed results or returns the pending/failed status.
  A new editor session or a changed idea creates a different request ID.

## Windows developer steps

From the local repository, ensure there are no uncommitted changes that need
to be preserved, then pull the existing branch:

```cmd
git status
git switch feature/buyer-order-flow
git pull --ff-only
cd functions
node --version
npm ci
node --test test/social.test.js test/social_content.test.js
cd ..
```

Use Node 22, as specified in the existing functions package. If the local
functions lockfile is missing, use `npm install` instead of `npm ci`.
If local lockfile changes conflict with pulling, stop and preserve them before
retrying; do not discard local work.

Edit the existing `functions/.env.brandnextdoor` and add exactly this line
(or change its existing value), retaining the prior configuration:

```dotenv
SOCIAL_CONTENT_PILOT_ENABLED=true
```

The flag defaults to false; manual drafts remain available to allowlisted users
even with generation disabled. Before deploying, create the dedicated secret with

```cmd
firebase functions:secrets:set SOCIAL_OPENAI_API_KEY --project brandnextdoor
```

Enter a valid OpenAI project API key at the hidden prompt. If the CLI says the
new secret already exists and offers to redeploy or destroy versions, decline
the combined action and use targeted deployment.

Deploy only the new endpoints:

```cmd
firebase deploy --only functions:manageSocialDrafts,functions:generateSocialCaption --project brandnextdoor
```

Review CLI output: only the two new callables should be created/updated. Do
not deploy all functions or Firestore rules; do not accept a prompt to delete
existing functions. If the CLI requests a missing secret/permission or shows
an unexpected deployment target, stop and investigate. Existing OAuth and
generation functions should not be redeployed by this command. This is a
deployment isolation strategy, not a guarantee against infrastructure outages.

Then run the updated Flutter application:

```cmd
flutter pub get
flutter analyze
flutter run
```

Choose the connected Android device. No new package dependencies are required.

## Acceptance checks on your phone

1. Sign in with the same allowlisted seller that previously connected
   Instagram. Confirm the username and connection still appear.
2. Open Social Studio. Verify the brand name/details are pre-filled from the
   seller dashboard (editable). Enter an actual promotion, choose a tone and
   generate. Confirm caption and hashtags appear and remaining attempts drop
   by one. Verify AI Credits balance is unchanged. Review text for accuracy.
3. Edit caption/hashtags, save, close and reopen the screen and app. Verify
   the saved draft persists. Update it, create a second draft, then delete
   only that draft. Confirm the original is unchanged.
4. Disable Wi-Fi/mobile data and try to refresh/save; verify a readable
   network error, no technical stack traces, and no misleading save success.
   Reconnect and refresh. If a response was lost while saving, refresh and
   reopen the latest saved version.
5. Verify a different allowlisted UID cannot see the first seller's drafts;
   a non-allowlisted UID cannot use either new callable.
6. Test the remaining allowance and failure/retry behavior using the local
   mocked tests rather than consuming all 30 live attempts unnecessarily.
   If the provider returns malformed text or fails, the allowance counts the
   reserved attempt. No duplicate provider call for the same request ID.
7. Verify Instagram is not posted to automatically and existing AI features
   still behave normally.

## Cost and privacy review

The server uses the fixed model `gpt-5.4-mini`, up to 500 completion tokens,
bounded fields, a 30-second provider timeout, no automatic provider retries,
and `store: false` on the request. OpenAI receives seller-entered brand
details and post ideas. Do not enter secrets, private customer data, or
sensitive data; `store: false` is not a guarantee of zero provider retention.
The seller is shown that generation uses AI, and must review the text.

Server-only data in the named database:

- `socialDraftWorkspaces/{sha256(uid)}`: user-scoped workspace and at most
  20 drafts, with versions for conflicting edits.
- `captionUsage/{sha256(uid)}`: lifetime reserved attempt count.
- `captionUsage/pilot-total`: project-wide reserved attempt count.
- `captionUsage/{sha256(uid)}/requests/{requestId}`: request digest, status,
  model, timestamps, result on success, and available actual token counts
  (prompt, completion, total, model). Unknown usage is not recorded as zero.
  No Meta connection token, OpenAI API key, or raw provider error is stored.
  Completed results remain server-side for idempotent replay; deleting a
  draft does not delete these records. No automated retention policy for
  these new pilot records is configured. The existing OAuth attempts TTL is
  unrelated; do not enable TTL for caption reservations or counters.

Check the Cloud Firestore named database after one live generation; compare
recorded actual token usage with OpenAI dashboard usage/billing. No dollar cost
is asserted by token counts alone; account-level billing remains authoritative.
Set provider budget alerts; they are not substitutes for the hard reservations.
Do not manually reset counters or delete request records while the pilot is
running. To stop AI generation, set the flag to false and redeploy only the new
two functions; manual drafts remain available.

## Validation status

Local mocked Node tests exercise authorization, named DB access, CRUD, version
conflicts, limits, provider request settings, concurrent reservations, replay,
failure, usage records, and existing OAuth behavior. These are not emulator
or production tests. Flutter analysis, Android run, live OpenAI and Firebase
deployment must be performed on the developer's machine.

Next milestone: validate this pilot end-to-end, then separately introduce
image generation under a reviewed wallet/cost model, image storage, user
confirmation and guarded Instagram publishing. Facebook Page integration
and engagement metrics will follow separately.

## Caption and saved-draft interaction regression checks

The remaining AI attempts now appear immediately above **Generate AI caption &
hashtags**, not at the top of the workspace. Generated text should appear in the
Caption and Hashtags fields, with an automatic scroll to the caption and a visible
confirmation. If generation fails, the inline status and a snackbar explain the
failure. If the response is pending, **Check AI request** reuses the same request
ID; changing the idea starts a different request.

Tap a saved draft from the bottom of the page. The app should return to the
editor, indicate **Editing saved draft**, and populate the values that were
actually saved. An idea-only draft has an empty caption by design. The row and
confirmation distinguish it from a draft with an existing caption.

Invalid AI-generated hashtags are filtered so a usable caption is not lost;
seller-edited drafts still use the strict validation rules. Provider failures
record an allowlisted reason and, when known, an HTTP status. The server does
not log the API key, raw provider response, user identity or prompt. A failed
provider attempt still uses the pilot allowance.

For this patch, create the dedicated secret as described above, then deploy only the modified caption function after pulling:

```cmd
firebase deploy --only functions:generateSocialCaption --project brandnextdoor
flutter test test/social_draft_workspace_test.dart
flutter run
```

If generation still fails, the developer can inspect the sanitized diagnostics:

```cmd
firebase functions:log --only generateSocialCaption --project brandnextdoor
```

Look for `Social caption generation failed` and the reason/HTTP status. Do not
share raw credentials, customer prompts, or Meta tokens. Existing Instagram
functions, draft management callable, wallet functions and Firestore rules are
unchanged by this patch. Flutter regression tests must be run on a machine with
the Flutter SDK; Node tests run with mocked Firebase and OpenAI.


## Dedicated OpenAI credential after HTTP 401

The live caption function reached the AI provider, but the provider returned
401 (authentication rejected). The existing App Check warning is separate:
the user was authenticated and enforcement was disabled for this private pilot.
App Check still must be configured and tested before public launch.

For the existing pilot, create a **new OpenAI project API key** with the
permissions needed to use the Chat Completions endpoint. Use the OpenAI API
dashboard, not a ChatGPT login or subscription credential. Store the key in
a new secret:

```cmd
firebase functions:secrets:set SOCIAL_OPENAI_API_KEY --project brandnextdoor
firebase deploy --only functions:generateSocialCaption --project brandnextdoor
```

The caption callable binds only this new secret. Do not overwrite, rotate,
delete or prune `OPENAI_API_KEY`; the deployed wallet uses that separate
credential. Do not redeploy other functions or Firestore rules for this fix.
The wallet, Meta connection, saved drafts, allowlist, App Check configuration
and existing caption-attempt counters are unchanged. No Flutter changes or
new app installation are necessary for this server-only correction. Confirm
the new function deployment, then make one caption attempt. If it fails,
inspect the sanitized function logs before trying again. Previously consumed
attempts are not automatically restored; the hard pilot limits are retained.
