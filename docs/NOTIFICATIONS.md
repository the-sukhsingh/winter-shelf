# In-app notifications and reminders

The header bell opens private borrowing activity. Book matches remain in their existing inbox, available from the notification center. Both contribute to the bell count. Counts cover current unread entries in each latest 24-item page, with `+` when older pages exist; they are not an all-history aggregate. Lists refresh every minute while open. These are in-app messages, without email or browser push permissions.

## Activity

Request creation, approval, decline, cancellation, pickup proposals, agreement, pickup and return write an alert for the other reader **in the same DynamoDB transaction** as the loan change. Confirmation alerts go to the proposer. Stable IDs and conditional inserts prevent duplicate delivery; action replays leave existing read state alone.

`Alerts` stores `notificationId` (partition key), `userId`, `campusId`, `loanId`, `copyId`, title, kind, created/read timestamps, due date, and relevant pickup plan version/time/location. Its `userId-createdAt` GSI supports descending 24-item pages. Pickup codes, hashes, reader notes and email addresses are never copied into activity. The authenticated user and campus scope both reads and updates.

`GET /me/alerts?cursor=...` rechecks each referenced loan through consistent batch reads. Superseded proposals, completed reminders and missing loans become earlier updates, excluded from current unread counts. `POST /alerts/{notificationId}/read` preserves the first read timestamp and rejects IDs belonging to another reader. Opening an alert fetches the party-authorized loan detail and brings that request to the front of the appropriate Requests tab.

## AWS background delivery

Loans stream changes → ReminderPlanner Lambda → EventBridge Scheduler one-time jobs → ReminderWorker Lambda → Alerts.

- Confirmed pickups: one hour before, for both readers.
- Borrowed copies: 9 am Asia/Kolkata the day before and on the return date, for the borrower.
- Overdue copies: 9 am the following day, once per due date, for both readers.
- A same-day arrangement made after its reminder time receives the applicable catch-up reminder in roughly 2–4 minutes. Earlier return stages that have already passed are skipped.
- Returned, cancelled or otherwise ineligible loans have pending jobs removed. A changed pickup plan replaces its job.

The planner reads the current loan rather than trusting an older stream image. Changes to notes or pickup-code attempts do not replan jobs. Delivery again verifies current state, campus, due date and applicable plan version, then conditionally checks that loan in the same transaction as deduplicated alert inserts. A return committed first blocks reminder delivery. An alert committed just before the return remains in history but is shown as an earlier update after the return.

One-time jobs delete themselves after completion. Scheduler has minute-level precision, so planned times are rounded up to the next minute. Retries use stable IDs and never reset read timestamps. The planner and Scheduler have an encrypted failure queue with 14-day retention; Lambda logs retain one week. Scheduler execution is restricted to this schedule group, and the planner can pass only its dedicated execution role. [AWS timing details](https://docs.aws.amazon.com/scheduler/latest/UserGuide/schedule-types.html).

No recurring table scans run in normal operation. Initial deployment should reconcile any existing approved/borrowed loans once with `node scripts/reconcile-reminders.mjs --apply`. Run without `--apply` to preview. This schedules reminders without fabricating past activity.

## Verification

`npm test` covers recipient ownership, safe projections, read guards, IST date boundaries, late catch-up, stale states, conditional delivery, and infrastructure permissions. `npm run test:notifications` uses the existing synthetic demo accounts and isolated copies to exercise request → approval → proposal → confirmation → actual Scheduler delivery → pickup → return, early-return suppression and retry deduplication. It writes `artifacts/notifications-verification.json` and removes its fixtures. `--keep` retains completed verification fixtures for browser checks; run `node scripts/verify-notifications.mjs --cleanup` afterwards.

Local browser demo mode reconstructs current events from local loans and checks reminders on refresh; only the deployed AWS application delivers while closed. GSI updates are eventually consistent, so a newly committed alert may take a moment to appear. This implementation uses a single campus timezone and one overdue reminder, without user-selectable quiet hours or repeated overdue nudges.
