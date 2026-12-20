# Loan extensions

Borrowers can request a later return date after pickup. Owners approve or decline from Incoming requests, and both readers see the latest extension details with the loan. Requests accept an optional reason of up to 300 characters, visible only to the two parties. A pending request does not change the current deadline. One extension can be pending per loan, and a fresh request can follow a completed decision.

The requested date must be a valid calendar date later than the current due date, no earlier than today in Asia/Kolkata, and within the copy's existing availability window. Overdue loans can request a future deadline; this does not erase their current overdue status while the owner decides. An owner can decline a request even if its proposed date has passed.

## Data and API

The Loans record gains `extensionVersion`, a latest `extension` snapshot (`requestId`, `fromDueDate`, `requestedDueDate`, `reason`, `state`, timestamps, decision actor), and `originalDueDate` on first approval. This preserves original borrowing-request replay after the due date changes. The app retains the latest extension snapshot; it does not provide a complete historical list of extension reasons or decisions. Earlier activity alerts remain in the notification history.

All three routes require a Cognito access token and a loan belonging to the configured campus:

| Route | Who | Body |
| --- | --- | --- |
| `POST /loans/{loanId}/extension-request` | Borrower | `requestId`, `expectedVersion`, `requestedDueDate`, optional `reason` |
| `POST /loans/{loanId}/extension-approve` | Owner | `requestId`, `expectedVersion` |
| `POST /loans/{loanId}/extension-decline` | Owner | `requestId`, `expectedVersion` |

Inputs reject unknown fields. Consistent reads validate the matching borrowed copy. A DynamoDB transaction checks loan state, both parties, old due date, extension version, the active copy pointer and (for request/approval) the availability limit. Approval sets the new due date in that transaction; decline leaves it unchanged. Each action atomically inserts a deduplicated notification for the other reader. Replays return recorded state without duplicating messages or resetting read timestamps. A pending request on a returned loan is displayed as closed and cannot be approved.

Return checks the due date it read, so a concurrently approved deadline cannot produce a stale return response. A return committed first blocks an approval. If the approval commits first, a later return can still complete normally after reading the new deadline. Neither action releases or modifies a different reservation.

## Notifications and reminders

The owner receives **More time requested**. The borrower receives **Extension approved** or **Extension declined**. The reason stays on the party-only loan detail and is not copied into notifications. Superseded or returned extension alerts are marked as earlier updates.

Request/decline do not replan reminders. Approval changes `dueDate`, causing the existing Loans stream planner to replace due-soon, due-today and overdue schedules. A delivery already queued for the old date is rejected by the reminder worker's expected-date check. Declined requests keep the original deadline and schedules. Reminder changes are asynchronous; their expected-date guards protect the interval before replanning completes.

## Verification

`npm run test:extensions` uses the existing synthetic demo accounts, temporary book copies and real API routes. It covers valid requests, decline/retry/approval, private alerts, read-state replay, all three rescheduled jobs, stale reminder invocation, competing requests and decisions, and approval racing return. Reports are written to `artifacts/extensions-verification.json`. `--keep` leaves isolated fixtures for browser testing; run `node scripts/verify-extensions.mjs --cleanup` afterwards. Unit tests cover permissions, campus boundaries, strict schemas, calendar rules and transaction conditions.

Local browser demo mode provides the same request/decision controls and validation. Its reminder behavior remains browser-local; the deployed AWS version handles scheduling while the app is closed.
