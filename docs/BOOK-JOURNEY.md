# The journey of a physical copy

Open any book's details to see **This copy's journey**: completed exchanges, newest first, and optional notes from returned-book readers. Active requests, reservations, due dates, pickup times/locations, account IDs and loan IDs are never included in this endpoint. The return timestamp is public to signed-in campus members and displayed as a campus calendar date.

## Reader flow

1. Borrow through the normal request → approval → pickup flow.
2. After the owner confirms return, a completed journey entry appears even if no note is posted.
3. Open **Requests → My borrowing** and find the returned loan. Choose **Leave a reader note**.
4. Write up to 500 characters. Notes are anonymous by default. The optional checkbox explicitly includes the borrower name recorded on that loan.
5. The note appears on that physical copy's journey. It can be edited, made anonymous again, or removed. Removing a note leaves the completed exchange in history.

Each completed borrowing has at most one note. A reader borrowing the same copy again gets a new completed exchange and a separate note opportunity. Another copy of the same title has its own independent history.

## AWS storage and privacy

A sixth retained/PITR DynamoDB table, **BookJourney**, uses `copyId` as its partition key and `entryId` as its sort key. The entry key combines the return timestamp with a SHA-256 hash of the loan ID, keeping ordering stable without exposing the original loan ID.

Return confirmation transactionally changes the loan to RETURNED, releases only its matching copy, and inserts the journey record. A return retry cannot create another exchange or affect a later reservation. Historical return replay can repair a missing entry without overwriting an existing one.

The table's internal borrower/loan/campus fields support authorization and idempotency. The history endpoint returns an explicit whitelist: entry ID, return timestamp, and optional note text/update timestamp/name. A name appears only if the saved consent flag is true. No email, borrower account ID, owner ID, pickup code, proposal or location is projected. Text is rendered as React text, never HTML.

Note writes require a same-campus RETURNED loan and its actual authenticated borrower. The owner cannot write that borrower's note. A transaction updates the private loan note state and public journey note together, checking both note versions. Concurrent edits have one winner; stale edits return 409. Identical retry payloads preserve the recorded result/version. Name opt-out and note withdrawal remove the public name atomically.

History reads query the copy's table partition consistently, 12 records at a time, newest first. Cursors are bound to the requested copy and contain only the copy/entry key. There are no scans in the normal history/note flow.

## API

| Endpoint | Behavior |
| --- | --- |
| `GET /books/{copyId}/journey?cursor=…` | Authenticated campus history; privacy projection and pagination |
| `POST /loans/{loanId}/journey-note` | `text`, optional `shareName` (default false), `expectedVersion` |

An empty `text` withdraws the public note; the completed exchange remains. Notes can be changed while the physical copy is reserved or borrowed by someone else, since the original loan is already returned. Note writes do not change copy availability or the later loan.

`npm run backfill:journey` migrates older RETURNED loans whose physical copies still exist. It uses an administrative scan and conditional inserts; existing notes and history are preserved. New returns need no migration. Local demo mode derives the same journey from this browser's completed demo loans and remains labeled as a local simulation.

## Verification

```powershell
npm run typecheck
npm test
npm run test:journey
npm run test:web
```

The live script performs two complete borrowing cycles on one isolated copy, tests anonymous/named notes, editing, withdrawal, concurrency and copy isolation, then removes its records. Separate controlled fixtures test 12+1 pagination and privacy projection. Evidence: `artifacts/journey-verification.json`.

`scripts/browser-journey.mjs` creates a temporary BORROWED copy through normal authenticated APIs, performs the owner's return and independent history reads, and cleans up the browser test's copy, notes, history and loan. Browser state evidence is recorded in `artifacts/browser-journey.json`. This is a hackathon prototype; note reporting/moderation, email delivery and live updates are not implemented. Use the journey refresh control to see another reader's latest changes.

## Deployed verification — 18 December 2026

- Backend stack and CloudFront frontend deployed successfully. All 88 automated tests across eight files passed, including 13 journey tests. Frontend/infrastructure TypeScript checks and production builds passed.
- Eleven live journey checks passed; temporary API copies, loans, notes and pagination fixtures were removed (`cleanupComplete: true`). Seven hosted-web checks passed.
- Hosted browser confirmed no journey entry or note editor while its temporary loan was BORROWED. After the authenticated owner confirmed return, the note editor became available.
- Browser posted anonymously, viewed the one-entry journey, edited the text, explicitly selected name sharing and republished. Independent owner-side API reads confirmed anonymous then named publication, with private loan fields absent in both cases.
- The edited note and opt-in survived reload. The returned-loan journey link focuses and scrolls to the timeline.
- Mobile page client/scroll widths matched at 375 px; journey dialog widths matched at 326 px. The name checkbox measured 17 × 17 px.
- The temporary browser copy, note, history and loan are removed after the walkthrough. Its cleanup timestamp is recorded in `artifacts/browser-journey.json`.
- **A Christmas Carol** retains one intentional completed showcase exchange and an anonymous note labeled “Demo reader note.” `scripts/demo-journey.mjs` resumes/reuses that same showcase loan. The six existing demo books and real user's account/profile remain intact.
