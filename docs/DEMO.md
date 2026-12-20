# Winter Shelf — hackathon demo

## Pitch (20 seconds)

Winter break is a good time to read, but buying every book is expensive and campus copies sit unused. Winter Shelf helps students discover nearby books, request a copy, arrange pickup, and return it. Each listing represents one physical copy. Owners stay in control of who borrows it.

## Prepare before presenting

1. Open [the deployed Winter Shelf](https://dv55655129e06.cloudfront.net). To publish changes, deploy the stack if infrastructure changed, then run `npm run deploy:web`. The URL also appears in `cdk-outputs.json` as `WebsiteUrl`.
2. Run `npm run demo:prepare` once. This creates two clearly named demo profiles and four sample listings through the authenticated API. Re-running resumes setup without duplicating listings. Run `npm run demo:check` to verify both logins and hosted-origin CORS.
3. Open the hosted URL in two separate browser profiles (or normal and incognito). Sign in as `owner` in one and `borrower` in the other. Credentials are in the local, gitignored `.env.demo` JSON file. Do not put this file in a submission, screenshot, recording, or repository.
4. These showcase accounts are admin-provisioned with synthetic emails, so they bypass the email-verification step. Real signup uses Cognito email verification. The sample listings explicitly state that no physical books are offered.
5. Have a small JPEG/PNG/WebP ready (under 5 MB). Set availability from today's campus date to at least next week. Use today's pickup date so the pickup code is available immediately.

The first hosted-browser rehearsal also created a fifth sample listing, **Winter Shelf — demo photo edition**, on the borrower profile. Its uploaded cover is available for demonstrating photo persistence. A cancelled Snow Queen request remains as ordinary history; all four seeded copies are available for a new rehearsal.

## Live walkthrough (3 minutes)

| Time | Action | Explain |
| --- | --- | --- |
| 0:00–0:20 | Show the landing page and sample catalog. Search for Snow Queen. | A shared campus shelf for winter reading. |
| 0:20–0:50 | Owner lists a book with a cover photo. | Private S3 uploads; one listing is one physical copy. |
| 0:50–1:20 | Borrower refreshes, opens that copy and requests today through next week. | A request alone does not hold a copy. |
| 1:20–1:45 | Owner opens Requests → Incoming and approves. | A DynamoDB transaction reserves the copy for exactly one borrower. |
| Optional | Either reader chooses Propose pickup. The other confirms or suggests another time. | Time is shown in India campus time; a counter-proposal needs fresh agreement. |
| 1:45–2:15 | Borrower refreshes and generates a pickup code. Owner enters it in Incoming. | Six digits, ten-minute expiry, limited guesses; show the code at physical pickup. |
| 2:15–2:40 | Both refresh. Show Borrowed and the due badge. | Due dates follow India campus time. |
| 2:40–3:00 | Owner checks receipt and confirms return. Borrower refreshes. | Return history remains; the copy becomes available again. |

For a same-day due badge, choose today as both pickup and return date. Show cancellation or decline only if time allows. Never edit a real loan's due date just to demonstrate overdue; explain it with the test evidence instead.

Pickup coordination is available in approved request cards. Use a future time later today if demonstrating the handover immediately: codes follow the confirmed appointment's campus calendar date. A new proposal clears existing codes; the other reader must confirm it. Refresh Requests on the opposite account to see changes. Details: [pickup coordination](PICKUP-COORDINATION.md).

## Wishlist extension (60 seconds)

The live app also has **Wishes → Campus wishes / My wishlist / Book matches**. The demo reader has a Snow Queen wish and a persisted match. The demo librarian has a Hobbit wish; the browser rehearsal published a sixth demo copy from **I have this book**, which prefills the listing title and author.

For a fresh notification in the demo reader account, post a wish for **A Christmas Carol** (if it has not already been used). Open Book matches and follow it to the available copy. The match does not reserve it; the usual approval/pickup/return flow follows. Use a fresh title or another physical copy for repeated new-alert demonstrations: each wish/copy pair is deliberately deduplicated and reopening does not reset a read alert.

See [wishlist architecture and matching rules](WISHLISTS.md). Notifications in this release are in-app, with the bell refreshing once per minute; there is no email or push delivery.

## Book journey extension (45 seconds)

Open **A Christmas Carol** and scroll to **This copy’s journey**. It has one genuine completed showcase borrowing and an anonymous note labeled “Demo reader note.” The copy is available again; its journey belongs to this physical listing, not every book with the same title.

In the demo borrower's **Requests → My borrowing**, the returned Christmas Carol loan offers **Edit your reader note** and **View this copy's journey**. The journey link opens directly at the timeline. Show the optional name checkbox, which starts unchecked for a new note. Returning a book adds an exchange even if its reader writes nothing; editing/removing a note does not remove the completed exchange.

Use the API/browser verification evidence to explain permission checks and concurrent editing. Details: [book journey](BOOK-JOURNEY.md). Re-running `node scripts/demo-journey.mjs` resumes or reuses this same showcase loan rather than creating another exchange.

## Notification moment (30 seconds)

Open the bell as the opposite reader after a pickup proposal or confirmation. Show the alert, use **View request**, and point out the agreed time and campus location. Mark an alert read and show that it stays read after refreshing. **Book matches** still opens wishlist matches.

For a reminder demonstration, confirm a pickup within the next hour; its catch-up reminder arrives in roughly 2–4 minutes for both readers. After 9 am IST, borrow a copy due tomorrow to demonstrate an upcoming return reminder. Return it before delivery to demonstrate pending job removal. Keep a recording of live delivery for a short stage presentation; distinguish actual scheduled delivery from a manually injected test event.

The bell refreshes every minute. AWS stores these in-app alerts while the app is closed. See [notification architecture and timing](NOTIFICATIONS.md).

## A little more reading time (45 seconds)

After pickup, open **Requests → My borrowing → Request more time**. Pick a later return date within the copy's availability window and add a short optional reason. Show that the due badge keeps the original deadline while the owner decides. In the other account, open **Incoming requests**, then **Approve extension** or **Decline extension**. Refresh the borrower view: approval changes its due badge and reminders, while decline preserves the existing deadline. The notification bell links each decision to its loan. Complete the return to show that extension actions close with the borrowing.

Choose the original borrowing deadline earlier than the copy's availability end so there is room for an extension. Details and test commands: [loan extensions](LOAN-EXTENSIONS.md).

## Waiting for the next chapter (60 seconds)

Open a held copy as the first queued reader. Show **My waitlist**, the private offer and its claim deadline. Other readers see their own positions and cannot claim that offer. Choose borrowing dates and click **Claim this offer**; show the pending request and its owner-review hold. Have the synthetic owner approve, then demonstrate pickup and return normally.

For expiry, use the recorded live verification: it first confirms a real 24-hour offer, then shortens only a disposable fixture to demonstrate actual EventBridge advancement to the next reader. Explain that passing by leaving or declining/cancelling a claim also advances the queue. Details: [timed offers](TIMED-OFFERS.md).

## Technical story (45 seconds)

```mermaid
flowchart LR
  Browser[React + TypeScript] --> CDN[CloudFront HTTPS]
  CDN --> Web[Private S3 frontend]
  Browser --> Auth[Cognito email authentication]
  Browser --> API[API Gateway JWT authorizer]
  API --> Lambda[TypeScript Lambda]
  Lambda --> DB[DynamoDB users, copies, loans]
  Lambda --> Photos[Private S3 photos]
  DB --> Stream[Loans DynamoDB stream]
  Stream --> Planner[Reminder planner Lambda]
  Planner --> Scheduler[EventBridge one-time schedules]
  Scheduler --> Reminders[Reminder delivery Lambda]
  Reminders --> Alerts[DynamoDB private activity]
  Lambda --> Alerts
```

The key engineering decision is conditional DynamoDB transactions: approval checks copy availability, pickup checks the active reservation, and return checks the matching loan pointer. Competing approvals cannot both reserve the same copy. Pickup secrets are hashed and salted, and plaintext is returned only when generated.

## Rehearsal and recovery

- Refresh the opposite role's Requests view after each action. The indexes are eventually consistent; the app does not claim real-time updates.
- To repeat the flow, return a borrowed copy first. A returned copy accepts a fresh request. Cancel an approved reservation before pickup if you need to reset it.
- Do not regenerate a code repeatedly; regeneration has a 30-second cooldown and replaces the old code.
- If a photo upload fails, retry the form. If venue internet fails, use a separately prepared local demo build with all three AWS variables unset. Local mode is labeled and saves data in one browser; it is not evidence of live AWS concurrency.
- Keep a short recording as a presentation backup. No recording has been generated automatically.
- The demo accounts and sample listings remain for rehearsal. They use real AWS resources and are identifiable by their names/conditions. Do not share their passwords publicly.

## Honest scope

Single-campus pilot; verified email is not verified student membership. No payments, delivery, chat, email reminders, or push notifications. Search filters loaded pages. Pickup codes confirm the app action, not a person's identity. Frontend is publicly reachable; catalog and loan APIs require sign-in. No custom domain is configured.

## Submission text

**Winter Shelf — borrow a story this winter.** A campus book exchange built with React, TypeScript and AWS CDK. Students share physical copies, request borrowing dates, and arrange pickup after owner approval. Expiring pickup codes, owner-confirmed returns and due-date tracking complete the exchange. Cognito secures accounts, private S3 stores photos, and DynamoDB transactions prevent two borrowers from reserving the same copy. CloudFront serves the frontend over HTTPS.

Attach the live URL, repository URL once you create one, architecture diagram, and your demo video. This document does not claim eligibility or submit the project to an event.

## Offer reminder walkthrough

Open Alerts as a waitlisted reader with a current offer in its final hour. “Your waitlist offer expires soon” shows the exact claim deadline in IST. Mark it read, refresh, and confirm it stays read. Choose View copy, enter borrowing dates and claim the offer. The owner approves, confirms pickup with the reader’s code, then confirms return. Reopen Alerts: the old offer reminder is an earlier update and no longer counts as current unread activity. Passing or expiry similarly invalidates the reminder and gives the next reader their own offer.

The automated `npm run test:offers` suite observes real Scheduler delivery using only a registered temporary fixture with a shortened deadline. Production offers remain 24 hours. Use `--keep` only for a private browser rehearsal and run `node scripts/verify-waitlist-offers.mjs --cleanup` afterward.

## Notification preferences walkthrough

Open Notifications → Notification preferences. Turn off Offer-expiry reminders and Save preferences; reload the page and show that the switch remains off. Keep Waitlist offers enabled to demonstrate that the exclusive offer itself still appears in My waitlist. Turn the reminder back on and save. The live verification script separately observes an actual scheduled reminder being suppressed while the setting is off, then verifies delivery after re-enabling. Existing alerts and their read state remain available after muting a category. Use Enable all and Save preferences to restore the demo defaults.
