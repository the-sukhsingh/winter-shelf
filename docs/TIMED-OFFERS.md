# Timed waitlist offers

The first eligible reader gets an exclusive offer when a copy is returned or an approved reservation is cancelled. Offers last 24 hours, shortened only by the listing's availability end at midnight IST. The private notification, book details and My waitlist show the exact deadline. Other readers can join the queue, but ordinary requests and owner approvals cannot bypass a held copy.

The recipient chooses borrowing dates and clicks **Claim this offer**. Claiming atomically creates a pending borrowing request and holds the copy during owner review. The offer's claim clock then stops; owner approval reserves the copy for pickup. The existing pickup-code and return flow continues normally. If the owner declines or either party cancels that pending claim, the next reader receives a fresh offer. A reader can pass an unclaimed offer by leaving. Missing the deadline removes that reader's membership; they can rejoin at the end while another offer holds the copy.

This replaces the previous broadcast-to-all availability policy. Only the current recipient gets a timed-offer notification. Older availability messages remain history and are excluded from current unread counts.

## State and transactions

| State | Who can act | Result |
| --- | --- | --- |
| Preparing next offer | Background worker | Select earliest eligible membership |
| Offered | Recipient | Claim with dates or pass by leaving |
| Offered, deadline passed | Scheduler/worker | Remove missed membership; offer to next reader |
| Claimed | Owner / borrower | Approve, decline, or cancel pending borrowing |
| Approved | Existing borrowing parties | Pickup, return, or cancel reservation |
| Queue empty | Campus readers | Normal borrowing requests resume |

The copy stores private `waitlistOffer` fields: offer ID, recipient, join ID, availability cycle, offered/expiry timestamps, state and optional claimed loan ID. `waitlistPending` blocks queue bypass between release and offer creation. `waitlistRevision` changes with membership joins/leaves, guarding the empty-queue handoff against concurrent joins. Book API responses strip these internal fields and expose only `waitlistHeld`. Recipient details are available only through that reader's authenticated waitlist state. The same campus and ownership checks apply throughout.

Offer issuance, its private alert, and membership verification are one DynamoDB transaction. Claiming updates that exact unexpired offer and inserts the pending loan atomically. Approval checks the matching claimed loan before reserving the copy. Passing, expiry and declined/cancelled claims conditionally release their own hold; stale actions cannot delete a newer offer or membership. Ordinary requests and approvals require no active offer and no pending queue barrier. POST operations can reconcile a pending/expired queue before retrying the availability checks; GET requests do not advance timers.

Claim requests use `POST /loans` with the existing fields plus optional `offerId`. Without it, ordinary requests cannot claim an offer. A claim stores `waitlistOfferId` on the party-private loan for replay and decision guards. Dates still respect copy availability and existing approval rules. A claimed offer remains held while the owner reviews; the borrower can cancel from Requests. There is no separate automatic owner-response deadline.

## Background expiry

The book stream runs the offer reconciler. An OFFERED record has a dedicated one-time EventBridge Scheduler job named `ws-offer-{offerId}` in the stack's waitlist-offers group. Its input contains only copy and offer IDs; the worker reads authoritative state and time. Normal offer creation has no public duration or clock override. Scheduler execution is group-scoped and can invoke only this worker. The worker can pass only its dedicated scheduler role.

Expiry is rounded up to the next minute for Scheduler's minute precision. Claims are rejected at the exact stored deadline even if the background job has not yet run. Each next reader gets their own new 24-hour window. Old jobs safely no-op after claim, pass, replacement or copy removal, then delete themselves on completion. Jobs are distinct per offer, avoiding one offer's cleanup deleting a successor's timer. Retries preserve offer deadlines and notification read state. Stream and asynchronous invocation failures go to the encrypted waitlist failure queue with 14-day retention; logs retain one week.

`node scripts/reconcile-waitlist-offers.mjs --apply` migrates existing available queued copies and repairs missing expiry schedules without extending existing offers. Run without `--apply` to preview. It uses a one-time administrative scan; runtime queue operations use copy partitions and user indexes. Wishlist matching treats waitlist-held copies as unavailable.

## Offer-expiry reminders

Each unclaimed offer also gets a one-time `ws-offer-reminder-{offerId}` job in the existing offer schedule group. It targets the same worker with `{copyId, offerId, kind: "REMINDER"}`. Legacy expiry payloads remain valid. The reminder is scheduled one hour before the deadline, rounded up to a minute. Offers created or repaired inside that hour get a catch-up job at least 90 seconds later; a window too short to deliver safely gets no reminder. EventBridge minute precision can add about a minute to delivery. Alerts appear in-app; no email is sent.

The worker uses the real server clock and consistently reads the offer. A DynamoDB transaction checks the same campus, available copy, recipient, join, availability cycle, OFFERED state, exact deadline and remaining membership before inserting `WAITLIST_OFFER_EXPIRING`. A stable notification ID prevents duplicate deliveries from resetting read state. Transient transaction conflicts propagate for retry. Expired, claimed, passed and replaced offers cannot generate new reminders. Existing alerts become historical when their offer stops being current; they no longer contribute to the current unread count. The alert opens the copy, where the reader can claim with dates or pass their turn.

The existing reconciliation script repairs both expiry and reminder schedules for already-open offers without changing their deadlines. Runtime permissions, retry limits, encrypted failure queue and automatic job deletion are shared with offer expiry. Stale jobs remain harmless until their scheduled execution. Local demo reminders are checked while the app is opened or refreshed.

## Verification

Run `npm run test:offers` (also `npm run test:waitlist`). It creates isolated synthetic copies and two temporary peer identities, then tests exclusive head delivery, claims, read-state replay, real scheduled reminder delivery and expiry, duplicate reminder/read-state preservation, stale reminder suppression, next-reader promotion, pass, cancellation/decline, normal borrowing after an empty queue, owner-approval protection, and claim/leave races. It first verifies a production-created window is exactly 24 hours, then shortens only one registered fixture with administrative credentials to observe real Scheduler expiry. It does not change the server clock or add a public test override. The report documents that controlled test.

`--keep` retains scoped fixtures for a browser walkthrough. Run `node scripts/verify-waitlist-offers.mjs --cleanup` afterwards; cleanup removes fixture memberships, copies, loans, alerts, journey entries, reminder and offer jobs, temporary peer profiles/accounts and credentials. Reports are `artifacts/waitlist-offers-verification.json` and `artifacts/waitlist-offers-browser-verification.json`. Unit tests cover exact deadlines, IST bounds, recipient privacy, schema guards, queue revision checks, idempotency and conditional state transitions. Local demo mode simulates the same queue when opened or refreshed; AWS handles expiry while the deployed app is closed.
