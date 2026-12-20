# Social Studio — private marketing image and post preview pilot

Builds on the working Instagram connection and caption/draft pilot. A seller
can enter a visual direction, generate a square AI marketing illustration,
review it alongside the caption/hashtags in a preview, save the image with a
draft, reopen the draft, and remove or replace the image. This is a text-to-image
pilot: it uses editable brand details and visual direction, not uploaded logos,
product photographs or reference images. Generated visuals are illustrative,
not evidence of what a real product looks like. Do not publish misleading imagery.
No publishing, Meta API requests, public URLs, scheduling or engagement is enabled.

## Safety and isolation

- Keep the existing `brandnextdoor` project, named `social-studio` Firestore
  database and deny-all client rules. Never change the default database or its
  rules for this pilot. No separate storage bucket or public URL is needed.
- Keep only your existing selected test UIDs in `SOCIAL_PILOT_UIDS`.
- A new feature flag, `SOCIAL_IMAGE_PILOT_ENABLED`, defaults to false. Image
  read/status is available to selected UIDs even with generation disabled.
- Only the image generation function uses `SOCIAL_IMAGE_API_KEY`. This is a new
  isolated secret; do not rotate, delete or prune the caption
  `SOCIAL_OPENAI_API_KEY`, the wallet `OPENAI_API_KEY`, or Meta secrets.
- 2 image provider attempts per UID, 6 across the project, cumulative during
  the pilot. Failed/timeout provider attempts count; no AI wallet credits
  are deducted and deleting a draft does not reset the allowance. Confirm
  before every new generation. Same request ID and input replay without
  another provider call; lost-response recovery works in the open editor.
- The fixed model is `gpt-image-2.6-flare`, with one 1024×1024 low-quality
  JPEG per attempt, compression 65, provider timeout 120 seconds, function
  timeout 180 seconds. The API request sends brand details, idea and visual
  direction to the image provider. Avoid sensitive/customer information.
  There is no automatic provider retry. Image availability may depend on
  organization verification, project/model access, usage limits and billing.
- Before a wider rollout: complete App Check, production IAM and wallet
  security review; validate supported named-database access, model availability,
  usage/retention and moderation policy. Existing App Check stays unchanged.

## Windows setup (existing pilot)

From the repository root, check for local changes before pulling, then pull
the same branch and run the backend tests on Node 22:

```cmd
git status
git pull --ff-only
cd functions
node --test test/social.test.js test/social_content.test.js test/social_image.test.js
cd ..
```

Create a new OpenAI API project key in the API dashboard. It needs access to
the Images generation endpoint and selected model; if the project is restricted,
use only the required image permissions. Do not revoke any existing keys.
The OpenAI organization may need verification before generating images.

```cmd
firebase functions:secrets:set SOCIAL_IMAGE_API_KEY --project brandnextdoor
```

Paste the new key only at the hidden Firebase prompt. Never print it, commit
it, paste it into Flutter, or share it in chat. If a secret already exists
and the CLI prompts to redeploy/destroy stale versions, decline and investigate
before using a targeted deploy.

Add one line to your existing `functions/.env.brandnextdoor`, preserving all
existing configuration:

```dotenv
SOCIAL_IMAGE_PILOT_ENABLED=true
```

Deploy ONLY these three functions. Two are new. The existing draft callable
is updated to support image attachments; it remains compatible with old clients.

```cmd
firebase deploy --only functions:getSocialImage,functions:generateSocialImage,functions:manageSocialDrafts --project brandnextdoor
```

Check that the CLI targets only those functions and no function deletions.
Do not deploy existing Instagram/caption/wallet functions or Firestore rules.
Targeted deployment minimizes disruption, not an infrastructure uptime guarantee.

```cmd
flutter pub get
flutter analyze
flutter test test/social_draft_workspace_test.dart
flutter run
```

## Phone acceptance tests

1. Sign in to an allowlisted seller with an already-connected Instagram
   account. Open Social Studio; the username, caption generation and saved
   drafts should still work.
2. Enter a real brand/promotion idea. In **Marketing image**, add a visual
   direction, e.g. "Warm cream and gold palette, natural tabletop lighting,
   handmade candle illustration, minimal layout". Confirm the separate image
   allowance displays 2 (or a lower existing count), select Generate marketing
   image and confirm one attempt.
3. Wait up to two minutes for the provider. The actual image should appear
   and the image allowance decrease by one. Caption attempts and AI wallet
   balance should remain unchanged. If failure or timeout occurs, inspect
   the status and logs rather than spending more attempts.
4. Generate or enter a caption, open Preview post, check the image and text
   together, close and save. Restart the app, reopen the saved draft and
   confirm the image and text reload. Reading the image must not consume an
   attempt. Remove image and save, then reopen to verify that it stays removed.
5. Verify a different allowlisted UID cannot read/attach the first user's
   image. Non-allowlisted/signed-out requests are rejected. Verify direct
   client access to the named Firestore remains denied.
6. Disable Wi-Fi, test image retrieval and friendly feedback, re-enable Wi-Fi
   and retry. Test actual quota failures with mocked tests rather than using
   all live attempts. No Instagram content should be posted automatically.
7. For provider errors:
   ```cmd
   firebase functions:log --only generateSocialImage --project brandnextdoor
   ```
   Look for `Social image generation failed` and safe reason/HTTP status. Do not
   send credentials, raw provider payloads, customer data or Meta tokens.

## Storage, usage and retention

For this small, capped pilot, the compressed JPEG is stored as base64 in a
private Firestore job document, with a hard 850,000-character ceiling before
persistence (well below Firestore's 1 MiB document limit). Oversize/malformed
images fail safely rather than being written. The JPEG marker check is a
lightweight provider-response validation, not a general file-upload validator.
The app decodes the image locally using the authenticated callable result; the
saved draft stores only the image ID and optional visual direction.

Server-only collections in the named database:
- `socialImageUsage/{sha256(uid)}` and `socialImageUsage/pilot-total`: hard
  reservation counters, isolated from caption counts and wallet.
- `socialImageUsage/{sha256(uid)}/requests/{requestId}`: digest, status, UID,
  timestamps, model/quality/size, available provider token usage, safe failure
  details and JPEG data on success. No raw prompt, API key or public URL.
- `socialDraftWorkspaces/{sha256(uid)}` retains optional `imageId` and
  `visualBrief` alongside the existing caption fields. The save transaction
  verifies the selected image is completed and belongs to the authenticated
  seller. A legacy client that omits these fields preserves existing values.
  Explicit null image ID removes an attachment; deleting a draft does not
  delete its private generation records. There is no automated retention
  policy for these bounded image records at this stage.

Record actual provider input/output token counts where provided. Compare
one live generation to the OpenAI usage dashboard/project billing and record
storage/read costs; tokens are not a dollar-cost guarantee. Unknown usage is
not represented as zero. Model pricing and availability depend on account
settings; verify official rates before pricing AI credits. Do not reset
reservation counters or delete request records while the pilot is running.

This private database storage approach is not the planned production asset
strategy. Before direct publishing, use a reviewed private object storage
design with explicit retention/deletion and temporary delivery that Meta can
fetch only after seller approval, plus safe publish idempotency and permission
review.

Official references:
- https://developers.openai.com/api/docs/models/gpt-image-2.6-flare
- https://developers.openai.com/api/reference/resources/images/methods/generate
- https://developers.openai.com/api/docs/guides/image-generation
- https://firebase.google.com/docs/firestore/quotas

## Validation

33 mocked Node backend tests pass, including existing OAuth and caption
regressions. Two new Flutter widget tests exercise image generation/preview/save
and reopening an attached image. Flutter SDK is unavailable in the editing
environment; run the widget tests, analyzer, real deployment and Android
acceptance testing locally. No live OpenAI calls or Firebase deployments were
made as part of this code change.
