# Day 3: pickup, return, and due dates

## Complete borrowing flow

1. Borrower requests a copy with pickup and return dates; owner approves it.
2. On the agreed pickup date (or later, through the due date), the borrower opens My borrowing and generates a six-digit pickup code.
3. At handover, the owner enters that code under Incoming requests and confirms pickup.
4. The loan and copy become `BORROWED` together. The copy keeps its `activeLoanId` and cannot be reserved by anyone else or cancelled as an uncollected reservation.
5. Both parties see the return deadline and an upcoming, due-today, or overdue badge. Filters show reserved/borrowed, overdue, and returned records among the loaded requests.
6. Once the copy is physically back, the owner checks the receipt acknowledgement and confirms return. The loan becomes `RETURNED`, and only its matching borrowed copy becomes `AVAILABLE` again.

## Pickup code rules

- Only the borrower can generate a code; only the owner can submit it.
- Codes are generated with Node's cryptographic random-number API, last ten minutes, and can be regenerated at most once every thirty seconds.
- A replacement code differs from the current code and invalidates it. The server stores only a per-loan salted SHA-256 digest, salt, expiry, issue time, and failed-attempt counter. Plaintext is returned only by the borrower-only generation endpoint.
- Hashes, salts, attempt counts, and issue times are stripped from every public loan response, including list results and idempotent request replays. The plaintext code is not logged or persisted by the cloud frontend; the borrower must regenerate it after reloading.
- Five incorrect six-digit guesses lock that code. Attempt increments use conditional atomic writes against the current code and loan state, so concurrent guesses cannot exceed the limit. A borrower can issue a replacement after the cooldown.
- Expired codes return HTTP 410, exhausted codes return 429, incorrect codes return 400, and changed/consumed reservations return 409. Malformed codes fail validation.
- Successful pickup removes all stored code fields in the same transaction that marks the loan and copy borrowed. Codes cannot be reused after pickup or return.
- Generation, confirmation, cancellation, and return all guard against stale record states. A pickup racing cancellation has exactly one winner.

Salted hashes protect plaintext at rest; they do not make a short numeric code an account password. Code verification is also limited to the authenticated owner and capped by expiry/guess limits. The code confirms agreement between the participants; the app cannot independently observe a physical handover.

## Database and API

No new tables are needed. Loans gain:

- Internal, short-lived fields: `pickupCodeHash`, `pickupCodeSalt`, `pickupCodeAttempts`, `pickupCodeIssuedAt`, `pickupCodeExpiresAt`.
- Audit fields: `pickedUpAt`, `pickupConfirmedBy`, `returnedAt`, `returnedBy`.
- Derived API fields: `dueStatus`, `daysUntilDue` (computed at read time, not stored).

| Endpoint | Caller | Result |
| --- | --- | --- |
| `POST /loans/{loanId}/pickup-code` | Borrower | One plaintext code, expiry, sanitized loan |
| `POST /loans/{loanId}/pickup` with `{ "code": "123456" }` | Owner | Transactionally mark loan/copy borrowed |
| `POST /loans/{loanId}/return` | Owner | Transactionally confirm return and release copy |

Pickup checks the exact hash/salt, expiry, attempt count, loan status, owner, campus, and copy pointer in conditional writes. Return checks the loan is borrowed and the copy is still borrowed under this `activeLoanId`. An old return replay returns the recorded loan and never touches a newer reservation.

## Due-date behavior

Dates follow `Asia/Kolkata`. A borrowed book is due through its due date and becomes overdue on the next campus calendar day. Days remaining are calculated using calendar dates, so UTC midnight does not shift the deadline. The dashboard checks the campus date every minute and also updates on reads and actions.

Returned and cancelled loans are never shown as actively overdue. Returned timestamps remain visible for history. Pending and approved reservations have not yet started borrowing; an expired pickup window requires cancellation and new agreed dates. This release does not send email/push reminders or automatically mark a physical book returned.

## Verification

Unit tests cover role checks, code secrecy, expiry, regeneration throttling, conditional guess counters, code consumption, atomic return, stale return replay, and India-midnight due status.

The live cloud suite completes request → approval → code → pickup → return using real temporary Cognito accounts. It also tests wrong/expired/replaced codes, five concurrent guesses, recovery with a new code, overdue status on an explicitly modified test fixture, and pickup racing cancellation. All fixtures are removed afterward.

For browser verification, `scripts/browser-handover-fixtures.mjs` creates one real temporary Cognito peer. It can approve the signed-in browser user's request, generate the peer borrower's code, confirm the user's pickup, and confirm return through the same authenticated API endpoints. Only a labelled listing owned by the browser user is seeded directly; borrowing requests and all handover transitions use the normal APIs. Counterpart passwords are random, in-memory, and never saved. The `overdue` command changes only a borrowed fixture's due date to yesterday to test the badge/filter without changing the server clock. Cleanup removes its peer account/profile, copies, and loans while preserving the real user account/profile.
