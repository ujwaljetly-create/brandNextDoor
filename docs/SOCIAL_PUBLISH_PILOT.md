# Social Studio — private Instagram feed publishing pilot

Adds one explicitly approved single-image feed post to the existing Unified
Login Instagram connection, AI captions, image generation and saved drafts.
The seller reviews the saved image, caption, hashtags and destination account
and explicitly presses Publish now. The caption ends with
"AI-generated illustration." This is an app-added disclosure, not a guarantee
that Meta will apply its own AI label. Review the content and Meta policies.
No scheduled posts, Facebook, video, carousel, engagement or automated posting.

## Deployment (existing Firebase project, Windows)

Check the working tree and fast-forward the existing branch. Run on Node 22:

```cmd
git status
git pull --ff-only
cd functions
node --test test/social.test.js test/social_content.test.js test/social_image.test.js test/social_publish.test.js
cd ..
```

Keep the same `brandnextdoor` project, `social-studio` named Firestore database,
deny-all client rules, and the existing private pilot UID allowlist.
No new database, collection creation, TTL policy, storage bucket, IAM change
to existing services, or secret creation/rotation is necessary.
Keep the saved Meta configuration and existing credentials
`SOCIAL_META_APP_SECRET` and `SOCIAL_TOKEN_KEY`. The existing Instagram
connection must have actually granted `instagram_content_publish`; having
the permission listed in the Meta configuration alone does not prove consent.
The app will report a missing publishing permission.

Append one line to the existing `functions/.env.brandnextdoor` file (do not
replace the file, change existing parameters, share keys or commit secrets):

```dotenv
SOCIAL_PUBLISH_PILOT_ENABLED=true
```

The flag defaults to false. Deploy ONLY these three **new** functions:

```cmd
firebase deploy --only functions:socialPublishImage,functions:getSocialPublishStatus,functions:publishSocialDraft --project brandnextdoor
```

Verify the CLI targets only these three entries. If the CLI asks to delete
any existing function or rotate/destroy any secret version, decline and stop.
Do not deploy the default Firestore rules, AI wallet, existing caption/image
or existing OAuth functions. This isolates the deployment and minimizes
disruption, but is not a guarantee against infrastructure outages.
The `socialPublishImage` HTTPS endpoint requires public invocation so Meta
can retrieve the approved JPEG; do not make the database publicly readable.
An organization policy that prevents a public invoker would block the pilot.
If the service URL differs from the expected us-central1 URL, stop and review.

```cmd
flutter pub get
flutter analyze
flutter test test/social_draft_workspace_test.dart
flutter run
```

## Android acceptance test

1. Sign in to the same allowlisted seller account with the existing connected
   Instagram professional account. Verify captions, images, AI credits and
   saved drafts still work. Open the saved draft with the generated image
   and caption; if there are unsaved edits, save again and review.
2. Preview. In Instagram publishing, verify the destination username and the
   allowance (3 per UID, 9 across all test UIDs, or a lower existing count).
   A request consumes one bounded publishing attempt when reserved, including
   failures after reservation. It does not deduct AI wallet credits or use a
   caption/image generation attempt.
3. Tap Publish to Instagram and cancel the confirmation. Verify that no
   post appears on Instagram and the allowance has not changed.
4. When ready, tap Publish to Instagram again, review the complete image,
   caption, hashtags and destination, then tap Publish now. This is a real
   post visible according to the Instagram account audience; use harmless
   test content rather than customer data or misleading images.
5. If Instagram is processing the image, wait a minute and tap Continue
   publishing to confirm the same saved post. Refresh publishing status
   does not send a create or publish request. A pending container can be
   continued for up to ten minutes from reservation. If the outcome is
   uncertain, check the Instagram profile and use Check Instagram status;
   never create a duplicate as a workaround. The app does not retry the
   actual publish POST. An unresolved outcome requires manual inspection.
6. Confirm Published, verify the exact image, caption, tags and disclosure
   in Instagram, reopen the draft, and verify Published persists and that
   the button cannot repost. Verify the wallet and other AI counts are
   unchanged. Delete the actual Instagram test post manually there if desired;
   removing a draft in Brand Next Door will not remove the Instagram post.
7. Test an offline status refresh, restore Wi-Fi and check again. Do not
   intentionally interrupt a real publishing request or exhaust the live
   allowance to test ambiguous outcomes; the mocked tests cover them.
8. If the Meta permission is missing, confirm the existing configuration
   contains it and the account is eligible, then reconnect only the test
   account if needed. No configuration changes should be made preemptively.
   For errors, run:

   ```cmd
   firebase functions:log --only publishSocialDraft --project brandnextdoor
   ```

   Look for Social publishing request failed and its stage/HTTP and Meta
   error codes. Never share the token, temporary image URL or API keys.

## Security and design

- The feature is gated off by default, and callable functions verify Firebase
  Auth and the existing UID allowlist. The backend reads the saved draft and
  private stored JPEG, verifies UID, exact saved version, current selected
  Instagram account, connection attempt and scope. Only the approved saved
  identifiers are sent by Flutter. The token remains server-side, encrypted
  at rest, and decrypted only for fixed Graph API calls. No OAuth flow change.
- Meta requires a fetchable image URL to create the media container. To stay
  within this small pilot's bounded private Firestore image strategy, the
  public HTTPS handler serves only the selected JPEG using a cryptographically
  random 256-bit capability. The raw capability is not stored in Firestore;
  its hash, references and expiration are recorded. It is valid for at most
  ten minutes, while the same approved draft and connection remain valid and
  before final publishing begins. GET/HEAD only; no listing, public bucket,
  permanent link, direct client database access, token or seller metadata.
  Anyone who obtains the URL while valid can access the approved image.
  Infrastructure HTTP access logs may contain the capability; do not share
  logs or URLs and restrict log access. The URL is revoked on readiness,
  expiry or terminal outcome, although Meta may retain its own media copy.
- Reservation counters and one-job-per-draft are transactional. A content
  fingerprint additionally blocks identical image-and-caption replay by
  the same seller to the same Instagram account, even in a new draft.
  A failed container with no publish attempt can be retried with a **new**
  draft (subject to allowance). Once the final POST is attempted, the app
  treats any error as ambiguous and never repeats it. A container status
  check can confirm a PUBLISHED result without another POST. No automatic
  retry or background scheduling. Stale pre-publish jobs fail closed;
  stale final publish jobs become unknown. Deleting drafts does not reset
  quota or duplicate protection.
- Server-only collections: `socialPublishUsage/{sha256(uid)}`,
  `socialPublishUsage/pilot-total`, nested `jobs/{draftId}`,
  `socialPublishLocks/{fingerprint}`, `socialPublishTickets/{ticketHash}`.
  Ticket records are deleted on terminal/ready transitions and enforced as
  expired on reads; an abandoned ticket/job may remain until status cleanup.
  Do not manually delete/reset these records during the pilot.
- Existing App Check enforcement remains unchanged; Firebase Auth and
  allowlist are not a substitute for production App Check, IAM, abuse
  prevention, retention/deletion, signed object storage delivery and
  Meta App Review/required access levels. The bounded public image handler
  is a deliberate private-pilot compromise, not the reviewed production
  object-storage design described in SOCIAL_IMAGE_PILOT.md. Complete those
  reviews (including Meta's AI-content disclosure requirements) before
  expanding outside the existing selected test accounts.
- To disable new publishing, set the flag false and redeploy just these
  new functions. Existing posts cannot be automatically undone.

Official Meta guide:
https://developers.facebook.com/docs/instagram-platform/content-publishing/

## Validation

44 mocked Node backend tests pass: 33 existing OAuth/caption/image tests plus
11 publishing tests covering auth, privacy, authorization, owner/version
validation, single publish, concurrent retries, continuation throttling,
uncertain response and read-only reconciliation, revocation, quota,
public handler, stale publishing and duplicate-content protection.
Node syntax checks pass. Two additional Flutter widget tests cover review/
cancel/confirm, dirty drafts and uncertain status; Flutter SDK is unavailable
in the editing environment, so the analyzer and Flutter tests must be run
locally. No Firebase deployment, real Instagram API call or post was made.
