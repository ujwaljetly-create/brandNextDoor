# Approved one-time testing credit grant

Campaign ID: `social-pilot-test-topup-01`. The owner approved the following
additive grants:

| Recipients | Extra allowance |
| --- | --- |
| All existing enabled Firebase Authentication users | 100 internal AI wallet credits |
| Existing enabled users in SOCIAL_PILOT_UIDS | 10 caption attempts, 3 image attempts, 3 Instagram publishing requests |

A new wallet also receives its original 30-credit first-use trial; existing
wallets retain their current balance and trial state. No credits are purchased,
redeemable as money, or charged when granted. Actual AI generations can incur
provider charges. Disabled/deleted users are skipped. Newly registered users
after the campaign snapshot do not receive this particular grant.

Social Studio remains private; this does not change the UID allowlist, provider
credentials, Meta permissions, feature flags, Firestore security rules, wallet
costs, previous requests, or publishing locks. Bonus totals are separate
from cumulative consumption counters and project-wide bonus totals increase
only by the grants actually applied. No client or callable can issue a grant.

## Deploy updated quota readers (Windows)

From the existing project checkout:

```cmd
git status
git pull --ff-only
cd functions
node --test test/social.test.js test/social_content.test.js test/social_image.test.js test/social_publish.test.js test/test_credit_grants.test.js
cd ..
```

Only roll out the six Social Studio callables that read/reserve the allowance.
No existing wallet function, OAuth function, rules, image delivery endpoint,
or secret changes. If first deploying the publishing feature, also deploy
`socialPublishImage` using the publishing pilot guide. Do not deploy all
functions. Wait for deployment success before applying the grant.

```cmd
firebase deploy --only functions:manageSocialDrafts,functions:generateSocialCaption,functions:getSocialImage,functions:generateSocialImage,functions:getSocialPublishStatus,functions:publishSocialDraft --project brandnextdoor
```

The old revisions still understand the original cap and cannot erase the separate
bonus records. Targeted deployment minimizes interruption, not an uptime guarantee.

## Administrative grant (one time)

Run the following from the functions folder on your own authorized computer
with Node 22 and the existing Firebase Admin SDK dependencies installed:

```cmd
cd functions
node scripts/grant_test_credits.js
```

The script uses Application Default Credentials (ADC), explicitly targets
`brandnextdoor`, reads the existing local `functions/.env.brandnextdoor`
allowlist without loading it into the process environment, and lists enabled
Firebase Auth users in pages. The owner must already have an authorized
administrative credential with permission to list/get Firebase Auth users and
read/write both Firestore databases. The Firebase CLI login alone is not ADC.
Prefer already-authorized service-account impersonation (Google Cloud CLI):
```cmd
gcloud auth application-default login --impersonate-service-account=SERVICE_ACCOUNT_EMAIL
```
Replace SERVICE_ACCOUNT_EMAIL with an existing, approved admin service account
you are already permitted to impersonate, not an arbitrary runtime account.
Alternatively use an existing securely managed admin credential already
configured as ADC. Do not create/share/commit a private key, weaken security
rules, give new broad IAM roles, or use a mobile Firebase token just to run this
script. If you have only a Firebase CLI sign-in and no authorized ADC, stop and
set up appropriate admin access with the project owner. Ordinary gcloud
end-user ADC may not work with Firebase Auth; see the official SDK setup guide.

The default run is a **dry run** and makes no writes. Review the printed
recipient counts and maximum grant totals. The script refuses to begin a new
campaign for more than 250 enabled accounts (budget review required). When
the counts and totals look correct:

```cmd
node scripts/grant_test_credits.js --apply
```

The first apply freezes the sorted eligible UID list. Rerunning the exact same
command after errors safely resumes, rechecking the account is enabled and
the tester still in the configured allowlist. Separate wallet and Social
Studio database transactions cannot be atomic across databases: a partially
completed campaign is possible, and the fixed ID makes resuming safe. Never
change the campaign ID to work around an error. Results log counts, not user
emails, UIDs, tokens or secrets.

The wallet grant creates an auditable ledger record and adds to the balance
in one transaction. Social quota grants create an audit record and increment
per-seller and project bonus totals in one transaction across the three
features. No consumption counter is reset; a repeated campaign cannot add
the same credit twice. The bonus total is stored separately at
`{usageCollection}/{hashedUid}/testCreditGrants/total` and
`{usageCollection}/pilot-total/testCreditGrants/total`. Per-user event records
share the campaign ID. The campaign snapshot is private in
`social-studio/testCreditGrants/social-pilot-test-topup-01`.

## Verify

1. Reload AI Credits on an existing account. Confirm 100 **additional** credits
   and a `test_credit_grant` ledger entry. A previously absent wallet has
   130 including its normal first-use trial.
2. Reload Social Studio on an allowlisted account. Confirm the additional
   10/3/3 attempts while keeping any unspent previous allowance (subject to the
   combined project cap). Try a single previously planned generation.
3. A non-allowlisted account receives its wallet grant only; it cannot access
   Social Studio. No draft or prior Instagram post becomes publishable again.
4. Run the same --apply command only if auditing/resuming the campaign; the
   result should report existing grants rather than new grants. Do not manually
   reset counters, delete grant markers or create new campaign IDs.

## Validation

53 mocked Node tests pass, including 9 new cases covering grant replay,
concurrent calls, recipient scope, normal wallet initialization, ledger and
counter preservation, all three extra quotas, failure on invalid data,
snapshot isolation, and resumed/disabled users. Node syntax checks pass.
No client changes, live grants, provider calls or deployments were made here.
A Firebase project administrator must execute the deployed/authorized grant.

Official Admin SDK and local ADC documentation:
https://firebase.google.com/docs/admin/setup
https://firebase.google.com/docs/auth/admin/manage-users
https://cloud.google.com/docs/authentication/provide-credentials-adc
