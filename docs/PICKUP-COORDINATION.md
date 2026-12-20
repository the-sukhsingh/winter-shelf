# Pickup coordination

For an approved reservation, either the owner or borrower can propose a pickup date/time, public location and optional note. The other person confirms it or sends a counter-proposal. Both see the agreed details on the request card, including after pickup/return.

## Rules

- A meeting time must be in the future, on or after the loan's pickup date and on or before its due date, measured in Asia/Kolkata campus time. The form labels India time (IST) explicitly and converts it to an ISO timestamp with a timezone.
- Locations are 3–120 characters; notes are optional, at most 240 characters. The form asks for a public campus spot rather than a home address.
- Only the two loan parties can propose. Only the person who did **not** make the current proposal can confirm it.
- Counter-proposing replaces the current plan. There is one current proposal rather than an unbounded message thread.
- Every successful proposal or confirmation increments `pickupPlanVersion`. Stale writes return 409 and never replace newer details. A retry with the same proposal identifier and details returns the recorded result without changing it.
- Changes are allowed only while the loan is APPROVED and its copy is still RESERVED with the matching `activeLoanId`. Picked-up, returned, cancelled and declined loans cannot be rescheduled.
- Planning is optional when no proposal exists, preserving the original date-based handover flow. Once proposed, the plan must be confirmed before generating or using a pickup code.
- Proposing or confirming clears any previously issued code. The code-issuance and code-use transactions check the plan version, so a concurrent reschedule cannot leave a usable stale code.
- For a confirmed plan, codes are available on its campus calendar date, through the loan's due date. The exact appointment time is for coordination: the app does not enforce arrival at a precise minute or automatically expire/cancel a reservation after a missed appointment.
- The original borrowing dates and listing location are retained. The agreed handover location is shown separately and does not change the owner's listing or loan due date.

## Data and API

No new AWS services or tables are needed. The Loans item stores:

```text
pickupPlanVersion: monotonically increasing integer (absent means 0)
pickupPlan:
  proposalId, at (UTC ISO timestamp), location, note
  state: PROPOSED | CONFIRMED
  proposedBy, proposedAt
  confirmedBy?, confirmedAt?
```

| Endpoint | Body |
| --- | --- |
| `POST /loans/{loanId}/pickup-proposal` | `proposalId`, `expectedVersion`, `at` with timezone, `location`, optional `note` |
| `POST /loans/{loanId}/pickup-agreement` | `proposalId`, `expectedVersion` |

Both use the existing Cognito JWT authorization. Requests first read the loan consistently, verify party/campus/state, then transactionally update the plan and check the matching reserved copy. This also prevents scheduling against a cancelled or already-picked-up copy. Pickup code fields are removed atomically and remain private in API responses.

The frontend resets displayed codes when a refreshed loan has a new plan version. Changes from the other reader appear after **Refresh requests**; this release does not add live chat, calendar invitations or proposal email notifications. The existing bell remains for wishlist matches.

Local demo mode mirrors proposals, mutual confirmation and code invalidation in browser storage. It does not provide cross-browser transaction guarantees.

## Verification

```powershell
npm run typecheck
npm test
npm run test:coordination
npm run test:web
```

The live script authenticates the two existing showcase accounts, creates isolated copies/reservations, checks validation, self-confirmation denial, counter-proposals, stale versions, replay behavior, invalidated codes, full pickup/return and proposal/pickup races, then deletes its own copies and loans. It writes `artifacts/coordination-verification.json`.

For a browser walkthrough, `scripts/browser-coordination.mjs` creates one labeled temporary copy and performs owner-side actions through the normal authenticated API while the browser stays signed in as the demo borrower. Its `cleanup` action removes that temporary copy and loan and records completion in `artifacts/browser-coordination.json`.

## Deployed verification — 18 December 2026

- Backend stack update and CloudFront frontend publication completed successfully.
- All 75 automated tests across seven files passed, including 12 new coordination tests. Frontend/infrastructure TypeScript checks and production build passed.
- All nine live coordination checks passed: authentication, time/location validation, self-confirmation denial, proposal replay, counter-proposal and acceptance, stale proposals, code invalidation, full pickup/return, concurrent proposals, pickup/rescheduling race and future-day code restrictions. API fixture cleanup completed successfully.
- All seven hosted-web checks passed.
- Hosted browser requested the temporary copy; the authenticated owner approved. Borrower proposed 6:09 pm at the main entrance; owner counter-proposed 5:40 pm at the west entrance; borrower confirmed. The agreed plan survived a full page reload.
- Browser generated a handover code, which the authenticated owner consumed. Browser showed BORROWED, no scheduling-change controls and retained agreed location/time. Owner confirmed return; browser showed RETURNED and retained the agreed handover details.
- Mobile scheduling form had equal document client/scroll widths (375 px), so it did not introduce horizontal overflow.
- Temporary browser copy and returned loan are removed after the walkthrough; existing demo data and the real user's account/profile remain intact. The nine-check report is `artifacts/coordination-verification.json`; browser cleanup is recorded separately in `artifacts/browser-coordination.json`.
