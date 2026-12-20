# Copy waitlists

Waitlists now use [exclusive timed offers](TIMED-OFFERS.md). The first eligible reader gets up to 24 hours to claim a returned copy. A missed or passed offer moves to the next reader; claiming holds the copy during owner review. My waitlist shows each reader's own position and offer deadline, with other readers' identities kept private.

Join and leave from a book's details or My waitlist. Existing memberships preserve their join order. A return or reservation cancellation prepares the next offer atomically with copy release, and background AWS scheduling advances unclaimed offers. Owner approval removes the claimed membership and continues the normal pickup/return flow.

API routes remain `GET/POST /books/{copyId}/waitlist`, `POST /books/{copyId}/waitlist/leave`, and `GET /me/waitlist`. Claim through `POST /loans` with an `offerId` and borrowing dates. Membership lists use 24-item pages with user-scoped cursors.

See the [timed-offer guide](TIMED-OFFERS.md) for rules, transactions, scheduling, migration and verification. The former broadcast availability policy has been replaced; its verification records describe that earlier release.
