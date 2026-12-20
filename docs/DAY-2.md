# Day 2: borrowing and reservations

## User flow

1. Open another reader's available copy and select pickup and return dates.
2. Submit a request. It appears under **Requests → My borrowing** as **Awaiting owner**. A pending request does not reserve a book.
3. The owner opens **Requests → Incoming requests** and approves or declines it.
4. Approval changes the request to **Reserved for pickup** and the copy to **Reserved**. Other pending requests remain open; another approval will fail while the copy is reserved.
5. Either party can cancel before pickup. A pending cancellation only changes the request. An approved cancellation also releases the matching copy.

Pickup confirmation and returns are implemented in [Day 3](DAY-3.md). Cancellation of `BORROWED` or `RETURNED` records is rejected, so a cancellation cannot release a copy that has already been handed over.

## State and ownership rules

```mermaid
stateDiagram-v2
    [*] --> REQUESTED
    REQUESTED --> APPROVED: Owner approves
    REQUESTED --> DECLINED: Owner declines
    REQUESTED --> CANCELLED: Either party cancels
    APPROVED --> CANCELLED: Either party cancels before pickup
```

- Ownership and campus membership come from authenticated identity and server records, never request-body IDs.
- Readers cannot borrow their own copy; only owners can approve or decline.
- Only the owner and borrower can read or cancel a loan.
- Pickup must be today or later in the campus timezone (`Asia/Kolkata`). Return must be on/after pickup and both dates must fall inside the copy's availability. Dates are checked again on approval, including requests that have gone stale.
- Exact request-ID replays return the recorded loan. Repeated successful actions return the recorded status without touching the copy again.
- New IDs are separate requests. This version does not enforce a unique pending request per borrower/copy.

## Transaction invariants

`POST /loans` atomically checks that the copy is still available and puts a new pending loan. It does not reserve it.

Approval uses one `TransactWriteItems` call:

1. Update the loan only if it is still `REQUESTED` and belongs to this owner and campus.
2. Update the copy only if it is still `AVAILABLE`, has no `activeLoanId`, belongs to the owner/campus, and still permits the requested dates. Set `status=RESERVED` and `activeLoanId=loanId`.

The whole transaction succeeds or fails. With two competing approvals, the copy condition permits only one reservation. The losing request remains pending and gets an HTTP 409 response.

Approved cancellation also uses one transaction:

1. Change the still-`APPROVED` loan to `CANCELLED`.
2. Change the still-`RESERVED` copy to `AVAILABLE` and remove its pointer **only if `activeLoanId` matches this loan**.

A repeated old cancellation returns its already-cancelled record and performs no write. It cannot free a newer reservation. Pending cancellation and decline affect only the loan.

Dashboard queries use eventually consistent secondary indexes. Action endpoints read the base loan/copy consistently and apply transactional conditions; a stale dashboard cannot bypass the reservation checks. Conditional/concurrency failures return a recoverable 409; unrelated database errors are not disguised as conflicts.

## Verification

Run `npm run typecheck`, `npm test`, and `npm run build` before deployment.

The live `npm run test:cloud` suite additionally checks:

- Requests do not reserve a copy, self-borrowing is blocked, and date/party checks apply.
- Two simultaneous approvals produce one success and one 409; the copy points to the winner and the loser remains pending.
- Cancelling the pending loser cannot release the winner's copy.
- Borrower and owner cancellation release approved reservations.
- Declining does not reserve or release a copy.
- Replaying an old cancellation preserves a newer reservation.
- Approval racing cancellation leaves consistent loan/copy states.
- Borrowing and incoming lists are scoped to the correct user.

For browser testing with the already signed-in account, `node scripts/browser-loan-fixtures.mjs setup <email>` seeds two clearly labelled test copies and two incoming requests. Synthetic peer IDs are test fixtures, not login accounts; real three-account authorization and race behavior is checked by the live suite. Run `node scripts/browser-loan-fixtures.mjs cleanup` afterward to remove only those copies and their loans, preserving the account and profile.

The fixture helper explicitly requests UTF-8 output from AWS CLI so title-based cleanup guards also work on Windows.

Local demo mode supports the same screens and transitions with browser storage. DynamoDB transaction guarantees apply to AWS mode; localStorage is not a cross-tab transaction engine.
