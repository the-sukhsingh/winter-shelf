# Verification

Latest deployed extension: [notification preferences](NOTIFICATION-PREFERENCES.md) — 203 automated tests, TypeScript checks, seven live preference checks and seven hosting checks passed on 19 December 2026. The authenticated settings API persisted nine independent categories, rejected forged fields and stale saves, and preserved settings across profile updates. Muted alerts did not block request, approval, pickup, return or exclusive waitlist claims. Wishlist matches and due reminders stopped and resumed according to the recipient’s settings. A real EventBridge reminder schedule completed while offer-expiry reminders were disabled without creating an alert; re-enabling and retrying that current reminder delivered it independently of waitlist-offer alerts. Existing notifications and read timestamps were preserved.

The hosted browser saved one category off, reloaded and confirmed persistence with the other eight still on. An existing reminder remained accessible and opened a successful claim. Counterpart approval, code-confirmed pickup and return used the normal authenticated API; the browser then showed Returned and the historical reminder. Enable all and Save restored the demo defaults. Reports: `artifacts/notification-preferences-verification.json` and `artifacts/notification-preferences-browser-verification.json`. Cleanup is scoped to registered fixtures, including temporary wishes and matches; original demo preference values are restored, and the real user account is untouched.

Latest deployed extension: [offer-expiry reminders](TIMED-OFFERS.md#offer-expiry-reminders) — 173 automated tests, TypeScript checks, 11 live offer/reminder checks and seven hosting checks passed on 19 December 2026. A real EventBridge Scheduler job delivered a private in-app reminder before a temporary offer expired. Duplicate delivery preserved its read timestamp; an early callback, claimed offer, expired offer and replacement offer could not create an invalid reminder. Actual scheduled expiry then promoted the next reader. Ordinary 24-hour creation, competing claims, approval, pickup, return, pass, cancellation and decline also passed. Only isolated registered test deadlines were shortened; production duration and server time stayed unchanged.

The hosted-browser walkthrough verified the reminder deadline, unread/read persistence, View copy navigation, claim submission and the Returned loan. The synthetic counterpart completed owner approval, pickup and return through the normal authenticated API. The old reminder became an Earlier update. Reports: `artifacts/waitlist-offers-verification.json` and `artifacts/offer-reminders-browser-verification.json`. Scoped cleanup removes test copies, loans, journey entries, memberships, alerts, temporary identities and both expiry/reminder schedules.

Latest deployed extension: [exclusive timed waitlist offers](TIMED-OFFERS.md) — 159 automated tests, eight live timed-offer checks, and seven hosting checks passed on 19 December 2026. The live run first confirmed a production-created offer lasts exactly 24 hours, then shortened only a registered disposable offer to observe actual EventBridge expiry and next-reader promotion. No server clock change or public duration override was introduced. The next reader received a fresh 24-hour window. Read-state retries, expired/stale events, competing claims, claim/leave races, pass/cancel/decline advancement, owner-approval bypass protection, and claim → approval → pickup → return all passed.

The hosted browser displayed position 1 of 2 and a private deadline in My waitlist, opened View offer, submitted borrowing dates with Claim this offer, and showed a held pending request. The existing synthetic owner approved the claim through the normal API; the browser showed pickup-code controls. After counterpart pickup and confirmed return, it displayed Returned and reader-note actions. Reports: `artifacts/waitlist-offers-verification.json` and `artifacts/waitlist-offers-browser-verification.json`. Cleanup removes the registered test data, offer/reminder schedules, two temporary peer identities and local test credentials, preserving the demo accounts.

Latest deployed extension: [copy waitlists](WAITLIST.md) — 145 automated tests, eight live waitlist checks, and seven hosting checks passed on 19 December 2026. Follow-up transaction and infrastructure checks passed after the final privacy adjustment. Live checks covered ordered memberships, duplicate and competing joins, safe leave/rejoin, private positions, scoped pagination, real return-stream delivery, departed-reader suppression, retry/read-state deduplication, repeated availability cycles, removal on owner approval, and joining racing return.

The hosted browser joined an unavailable copy at position 2 of 2, left, rejoined, and saw it in My waitlist. An owner-confirmed return through the normal API delivered real availability alerts to both queued readers. My waitlist changed to Available again; opening the alert marked it read and opened that copy with borrowing dates and Request this copy available. Reports: `artifacts/waitlist-verification.json` and `artifacts/waitlist-browser-verification.json`. Scoped cleanup removes the temporary copies, loans, memberships, history, alerts, schedules, peer profiles, two administrator-created test identities, and local temporary credentials while preserving demo accounts.

The expanded stack exposed the 100-resource limit in the previous verification inventory call. Script inventories now use paginated `list-stack-resources`, including cleanup and backfill helpers. This change does not alter application permissions or data.

Latest deployed extension: [loan extensions](LOAN-EXTENSIONS.md) — 124 automated tests, seven live extension-flow checks, and seven hosting checks passed on 19 December 2026. Live checks covered borrower permissions and validation, decline/retry/approval, unchanged deadlines while pending, all three reminder jobs moving to the approved date, old-job suppression, idempotent notifications, competing requests/decisions, and approval racing return.

The hosted-browser walkthrough submitted an extension with a reason, observed the unchanged pending deadline, reloaded after a decline, submitted a revised request, saw the approved due badge and notification, followed that notification to the loan, and completed owner-confirmed return. The synthetic owner performed counterpart decisions and return through the normal authenticated API. Returned copies retained extension details, removed request controls, and offered reader notes. Reports: `artifacts/extensions-verification.json` and `artifacts/extensions-browser-verification.json`. Cleanup removes only the three registered temporary copies and their loans, journey entries, alerts and schedules.

Latest deployed extension: [in-app notifications and AWS reminders](NOTIFICATIONS.md) — 107 automated tests, eight live notification/reminder checks, and seven hosting checks passed on 18 December 2026. The final infrastructure check also verified asynchronous delivery failures go to the encrypted queue. Real EventBridge Scheduler jobs delivered pickup reminders to both readers and an upcoming-return reminder to the borrower; no manual invocation occurred before those deliveries. A returned copy's pending jobs were deleted without delivering its reminder. Retry, read-state, stale-plan, privacy and complete pickup/return checks passed.

Hosted-browser checks on 18–19 December confirmed unread filtering, marking an alert read, the changing bell count, and request navigation. The delivered upcoming-return reminder remained read across browser restoration, became an earlier update after return, and its return-confirmation alert opened the correct completed loan with the reader-note action available. Machine-readable results are in `artifacts/notifications-verification.json`; temporary verification copies, loans, activity, journey entries and schedules are removed using the scoped cleanup script.

Latest deployed extension: [book journey verification](BOOK-JOURNEY.md) — 88 automated tests, 11 live journey checks, seven hosting checks, and the complete hosted-browser return/note/edit/name-consent/history flow passed on 18 December 2026.

Latest deployed extension: [pickup coordination verification](PICKUP-COORDINATION.md) — 75 automated tests, nine live coordination checks, seven hosting checks and a complete hosted-browser proposal/counter-proposal/agreement/pickup/return walkthrough passed on 18 December 2026.

Latest extension: [campus wishlist and match verification](WISHLISTS.md) — deployed, 63 automated tests, 10 live discovery checks and 7 hosting checks passed on 18 December 2026.

Checked locally on December 17, 2026:

- TypeScript checks passed for the frontend, API handlers, CDK, and tests.
- Production Vite build passed.
- Thirteen automated tests passed across validation, API authorization/persistence, and infrastructure assertions.
- AWS CDK synthesized the CloudFormation template successfully.
- npm installation audit reported zero vulnerabilities after updating the test runner and aligning Vite dependencies.
- Browser checks passed for creating two demo reader profiles, publishing a book, displaying the owner’s shelf, discovering that book as the other demo reader, searching by author, filtering by category, and displaying details.
- Inspected the rendered interface at desktop and narrow widths. Corrected the mobile refresh button's accessible name and reduced long cover-title text size.

## Live deployment

The `WinterShelf` stack and CDK bootstrap resources are deployed in `ap-south-1`. CloudFormation reports `CREATE_COMPLETE`. The local frontend at http://127.0.0.1:5173 now reads the real stack outputs from `apps/web/.env.local`; the Vite server restarted and the production build passed with that configuration. Amplify Hosting has not been provisioned.

Live backend checks passed using two temporary administrator-created test identities:

- Unauthenticated catalog access is rejected.
- Cognito SRP sign-in produces an access token accepted by the API.
- Profiles persist in DynamoDB.
- API CORS preflight permits the configured local frontend origin.
- Unsupported photo types are rejected.
- Presigned S3 photo uploads succeed with CORS headers.
- Book listings persist with the authenticated owner's identity.
- Signed photo reads return the uploaded bytes; unsigned reads return 403.
- Duplicate copy IDs return 409.
- A second reader can see the listing, but cannot claim its photo or see it in their personal shelf.
- The second reader discovers the listing in the campus catalog.

See `artifacts/cloud-verification.json` for the timestamp and cleanup result. These automated tests deliberately use admin-created identities; the browser checks below cover the real account flow separately.

## Live browser verification completed

The user completed signup, email verification, and sign-in in the browser. An independent Cognito lookup confirmed `UserStatus=CONFIRMED` and `email_verified=true`.

Browser checks against the deployed backend passed:

- Created the explicitly labeled book `Winter Shelf — browser upload test` under the signed-in user's profile.
- Selected `artifacts/verification-cover.png` through the browser file chooser and published it using the real S3 upload flow.
- Confirmed the listing appeared in the campus catalog and on My shelf.
- Confirmed the browser decoded the uploaded cover at its original 240×340 dimensions from the private S3 bucket's signed URL.
- Opened the details dialog and verified the title, author, condition, pickup location, owner, and availability dates returned by the live API.
- Reloaded the page completely; the authenticated session, persisted listing, and S3 cover all loaded again.
- Selected an unsupported text file and confirmed the JPEG/PNG/WebP validation error.
- Selected a PNG fixture of 5 MB + 1 byte and confirmed it was rejected before upload.

The test listing and its uploaded photo are removed after verification; the user's account and profile are preserved. See `artifacts/browser-test-cleanup.json` for the cleanup receipt. Amplify Hosting is still not provisioned; the local frontend is connected to the deployed AWS backend.

## Day 2 implementation and verification

Day 2 adds the retained Loans table with owner, borrower, and copy indexes; seven authenticated routes; transactional request/approval/cancellation handling; date and party validation; and borrowing/incoming screens. The existing stack updated successfully with `UPDATE_COMPLETE`. No existing data resource was replaced.

- TypeScript checks passed for the frontend, shared date rules, API handlers, infrastructure, and tests.
- Production build passed.
- All 31 automated tests passed across four test files.
- All 23 live cloud checks passed using three temporary Cognito identities. These include simultaneous approvals (one 200, one 409), cancellation of the pending loser, cancellation by either party, old-cancellation replay against a newer reservation, and approval racing cancellation. Copy and loan records remained consistent in each case.
- The live suite removed its temporary identities, profiles, loans, copy, and photo. `artifacts/cloud-verification.json` records all checks and successful cleanup.

The signed-in browser was tested against two explicitly labelled fixture copies and synthetic peer requests:

- Reversed borrowing dates produced a clear error before submission.
- A valid request appeared under My borrowing as Awaiting owner.
- Borrower cancellation changed it to Cancelled.
- Owner approval changed an incoming request to Reserved for pickup.
- Attempting to approve a competing request displayed the server's 409 conflict message.
- The owner declined the remaining pending request and cancelled the approved reservation.
- My shelf showed the copy Available again.
- A full browser reload preserved the cancelled borrowing request and the owner's declined/cancelled decisions.

Browser fixtures are removed using the scoped helper; `artifacts/day2-browser-fixtures.json` records their IDs and cleanup timestamp. The user's account and profile remain intact. Details and state invariants are in [DAY-2.md](DAY-2.md). Pickup confirmation, returns, and reminders remain outside Day 2.

## Day 3 implementation and verification

Pickup codes, transactional pickup/return, due-date tracking, and request filters are implemented and deployed. The AWS stack reports `UPDATE_COMPLETE`; three authenticated routes were added without replacing any tables or storage. The local frontend uses the same deployed endpoint.

- TypeScript checks and the final production build passed.
- All 49 automated tests passed across five test files.
- All 32 live cloud checks passed, including the complete request → approval → code generation → pickup → return flow using real temporary Cognito accounts.
- Code tests verified wrong/expired/superseded codes, borrower-only generation, owner-only confirmation, hash secrecy in all loan responses, atomic code consumption, a five-guess cap under concurrent requests, and recovery with a replacement code.
- Transaction tests verified stale return replays cannot release a newer reservation and pickup racing cancellation has exactly one winner with consistent loan/copy states.
- Date tests verified upcoming, due-today, overdue, and returned states, including the India-midnight boundary. Live overdue checks changed only explicitly labelled test data, without changing the server clock.
- The first live run encountered a transient S3 connection timeout and cleaned up its fixtures. The successful retry used bounded retries only for connection-establishment failures before a request body reaches AWS. Its report is in `artifacts/cloud-verification.json` with `cleanupComplete=true`.

The browser completed both roles with a real temporary Cognito peer performing counterpart actions through the normal API:

- Owner approved the peer's request, rejected a wrong code, entered the valid code, and saw Borrowed plus the return deadline.
- Return submission was blocked until the owner checked the physical-receipt acknowledgement. Confirmation produced Returned and made the copy available again.
- Borrower submitted a same-day request, received the peer owner's approval, generated a visible expiring code in the browser, and had that code accepted by the peer owner.
- Borrower saw Due today, then Overdue by 1 day and inclusion in the Overdue filter after a controlled fixture date change.
- After owner-confirmed return, the fixture disappeared from Overdue and remained in Returned history. The returned status and timestamps survived a full reload.
- Fast navigation immediately after reload exposed a profile-restoration race. The frontend now waits for the profile lookup before allowing profile-dependent actions; the same fast reload/navigation check passed with no duplicate profile prompt. No profile form was submitted during this check.

Day 3 browser fixtures are scoped by `artifacts/day3-browser-fixtures.json`; cleanup removes their two copies, loans, temporary peer profile, and temporary peer account, preserving the real user account and profile. See [DAY-3.md](DAY-3.md) for behavior, state guards, and testing utilities. Email/push reminders and public frontend hosting remain outside this change.
# Day 4 launch

The public frontend is deployed at https://dv55655129e06.cloudfront.net. See [Day 4 deployment and verification](DAY-4.md) for the launch checks and [demo guide](DEMO.md) for the presentation walkthrough. The latest machine-readable reports are `artifacts/cloud-verification.json` and `artifacts/web-verification.json`. Demo credentials live only in ignored `.env.demo`; do not include them in a submission.

