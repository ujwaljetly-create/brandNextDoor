# Brand Next Door — Public app landing page and Instagram CTA

Sellers can now include a fixed Brand Next Door call-to-action in new, explicitly
approved Instagram feed posts. The footer is added by the server, not generated
by AI or controlled by the seller. For example, after deploying the proposed
landing site and confirming the URL:

```text
Find this brand on the Brand Next Door app.
App availability & download: https://brandnextdoor-app.web.app/
```

The public landing page is in `landing/`. It uses the current Flutter app logo
and colours and includes real availability status. Android is in testing; iOS is
planned. Neither store button is active until an administrator adds a verified,
public store listing in `landing/release-links.js`. This is not the app itself
or a sign-in page. It collects no information, accesses no Firebase database,
uses no third-party tracking, and contains no Firebase credentials. No APK or
fake store URL is exposed. The current Android package identifier is
`com.example.brand_next_door` with debug release signing, so no permanent store
URL is assumed; complete app release preparation separately.

## 1. Publish the landing page first

Use a separate Hosting site in the existing `brandnextdoor` project to avoid
overwriting an existing website or the main Firebase configuration. The proposed
site ID is `brandnextdoor-app`; site IDs are globally unique, so availability
must be checked. The following commands run from the repository root (where
`firebase.landing.json` is located):

```cmd
git status
git pull --ff-only
firebase hosting:sites:list --project brandnextdoor
```

If `brandnextdoor-app` is not already present and available, create it:

```cmd
firebase hosting:sites:create brandnextdoor-app --project brandnextdoor
```

If the site exists, confirm it belongs to this project and is the intended
dedicated landing site before deploying. If the name is unavailable, choose an
available dedicated site ID and substitute it in the remaining commands and
URL. Do not overwrite an existing unrelated site or delete any site.

```cmd
firebase target:apply hosting brandnextdoor-landing brandnextdoor-app --project brandnextdoor
firebase deploy --only hosting:brandnextdoor-landing --config firebase.landing.json --project brandnextdoor
```

This targets only static Hosting content and does not deploy Functions,
Firestore rules or Auth configuration. The target mapping is recorded in the
local `.firebaserc`. Do not modify other mappings.

Open the actual Hosting URL reported by the CLI in a browser, preferably also
on your phone with no Firebase session. Verify the real Brand Next Door landing
page loads, the Get the app anchor works, and both store statuses honestly show
pre-launch availability. Make sure the site is reachable over HTTPS before
putting the URL in posts.

## 2. Configure publishing after the site is live

Edit the existing `functions/.env.brandnextdoor` and append one public,
non-secret setting, using the URL that you just verified:

```dotenv
SOCIAL_POST_LANDING_URL=https://brandnextdoor-app.web.app/
```

Keep all existing settings and private pilot allowlist; no secret creation,
rotation, new API permissions, database rules, counters or storage changes.
A blank or omitted URL preserves the old unbranded publishing behavior during
the rollout. This parameter accepts an HTTPS URL without credentials,
query parameters or fragments, at most 120 printable ASCII characters.
Do not put a placeholder, a test URL, or a secret in the footer.

Run the regression tests:

```cmd
cd functions
node --test test/social.test.js test/social_content.test.js test/social_image.test.js test/social_publish.test.js test/test_credit_grants.test.js test/social_landing.test.js
cd ..
flutter pub get
flutter analyze
flutter test test/social_draft_workspace_test.dart
```

Install the updated Android client on the allowlisted test phone. Then deploy
only the two updated publishing callables:

```cmd
firebase deploy --only functions:getSocialPublishStatus,functions:publishSocialDraft --project brandnextdoor
```

This does not redeploy the public image delivery endpoint, AI wallet, caption
or image generation, or OAuth functions. Do not agree to delete or rotate
existing secrets or functions. No planned interruption to those features.
With the landing URL configured, an older app that cannot preview and approve
the footer cannot start a new branded post; update the test client. Previously
approved/in-progress requests and already-published drafts are not modified.

## 3. Physical phone test

1. Open an unpublished saved image-and-caption draft in Social Studio. Refresh
   publishing status. The post preview should include the exact Brand Next Door
   footer; the confirmation dialog must include it before publishing. A new
   unsaved draft sees the final link after saving.
2. Select Publish to Instagram and cancel. Verify no new post was created.
3. Review the image, original caption, hashtags, AI illustration disclosure and
   branded footer. Confirm only if happy with the actual real Instagram post.
4. Confirm the footer appears in the published Instagram caption. Most standard
   feed captions render external URLs as text, not reliably clickable links;
   the official app link can also be added manually as a clickable profile link
   by the seller if they choose. Brand Next Door does not automatically edit
   seller biographies, profiles or existing posts.
5. Open/reopen the saved draft and confirm its published state persists. No new
   AI or publishing allowance change from loading or previewing. No
   duplicate publishing. Previously published captions are not retroactively
   changed; edit any earlier post manually in Instagram if desired.

## Implementation notes

- Server status sends the intended footer; the final confirmation sends the
  exact reviewed footer. The backend rejects an omitted/stale footer before
  consuming a publishing attempt. Server constructs the actual caption from
  the saved, validated caption, tags, disclosure and configured link. It never
  trusts arbitrary client-supplied caption/URL text. If the combined caption
  exceeds 2,200 UTF-16 units, the seller must shorten it.
- Reservation stores the approved footer; a continuation uses that snapshot
  even if configuration later changes. Base content fingerprint and base
  caption hash are unchanged for earlier posts and pending jobs. This is
  important for old image delivery revisions and duplicate protection.
- Store links are intentionally disabled until public availability. After
  approval, update `landing/release-links.js` with real official store URLs and
  redeploy the same dedicated Hosting target. Instagram links do not need
  to change. The page rejects non-store destinations. The user must verify
  the listing works before filling in its URL. Future brand-specific deep links
  are a separate milestone.
- To disable the new footer for future posts, set
  `SOCIAL_POST_LANDING_URL=` and redeploy the same two callables. Earlier
  posts cannot be modified retroactively.

## Validation

63 mocked Node tests pass (previous 53 plus 5 publishing CTA tests and 5
landing page static/config/browser-script tests). JavaScript syntax checks
pass. Flutter confirmation widget test updated; Flutter SDK not available
here. Attempted headless-browser render was blocked by missing Chromium
binary, so validate actual responsive layout on your phone and desktop after
Hosting deploy. No Firebase Hosting or Functions deployment, store listing
verification, or actual Instagram publication performed from this workspace.

Official references:
- https://firebase.google.com/docs/hosting/multisites
- https://firebase.google.com/docs/hosting/test-preview-deploy
- https://developers.facebook.com/docs/instagram-platform/content-publishing/
