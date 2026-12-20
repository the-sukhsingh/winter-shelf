# Campus wishes and book matches

Winter Shelf now supports a demand board, personal wishlists and an in-app matching inbox.

## Reader flow

1. Open **Wishes → Post a book wish**. Enter the title, optional author and an optional campus-visible note. The form explains that your display name and note will be visible on the board.
2. Existing available copies are checked immediately. **My wishlist** shows open and closed wishes.
3. **Book matches**, also reachable through the header bell, shows matching copies and their current availability. Opening a copy marks the notification read; request borrowing through the usual form.
4. Another reader can choose **I have this book** on the board. The listing form prefills title and author. Publishing a copy triggers background matching.
5. **Close wish** stops new matching atomically. Reopen it later to check available copies again. Existing alerts stay in history and show that the wish is closed.

Matches are in-app notifications. The bell checks once per minute while signed in; refreshing the board/inbox checks immediately. Its count covers unread, actionable matches on the most recent loaded notification page, not a global unread total. Email/push delivery and due-date reminders are separate future work.

## Matching rules

- Title matching ignores case, accents, punctuation and repeated whitespace. It does not guess synonyms, missing articles or similar titles.
- An author, when supplied, must match under the same normalization. Otherwise any author for that title can match. Editions are not indexed separately.
- Only same-campus, AVAILABLE, non-expired copies belonging to another reader match. A copy available in the future can match; the borrowing form enforces its actual dates.
- Each wish/copy pair has one deterministic notification ID. Retries, reopens and returned copies do not reset its read state or create duplicate alerts.
- Matching does not reserve a copy. The inbox rechecks current book/wish state, and the normal borrowing transaction still controls reservations.

## AWS architecture

Existing BooksApi Lambda handles seven new authenticated routes. Two retained/PITR DynamoDB tables store wishes and notifications. BookCopies gains a normalized `titleKey-createdAt` GSI. Wishes has campus, user and title GSIs; notifications has a user GSI. Normal requests use indexed queries, not table scans.

BookCopies DynamoDB Streams invoke a dedicated matching Lambda after inserts/updates. The worker reads the current copy and queries matching wishes. It transactionally checks that each wish is still OPEN and owned by the expected campus reader before conditionally inserting an alert. This prevents closed-wish races and preserves read state on retries. Partial batch failures retry three times; discarded stream metadata goes to an encrypted SQS failure queue retained for 14 days.

Posting/reopening a wish and refreshing My wishlist query the title index to find existing copies and repair index/stream timing races. Reads are paginated at 24 wishes/notifications. Refresh repairs the returned wishlist page; load more to repair further pages. Availability is rechecked when the match inbox is loaded and when opening/requesting a copy.

During infrastructure updates, an added GSI can still be backfilling after CloudFormation finishes. Saved wishes remain usable during that transition; refresh after the index becomes ACTIVE. The one-time `npm run backfill:discovery` adds title keys to older copies without altering their ownership, content or state. It uses an administrative scan only for migration.

## API

| Route | Behavior |
| --- | --- |
| `GET /wishes` | Campus open-wish board |
| `POST /wishes` | Post a wish; normalized duplicates return the existing open wish |
| `GET /me/wishes` | Own wishes, including closed; recheck returned open wishes |
| `POST /wishes/{wishId}/close` | Owner closes a wish |
| `POST /wishes/{wishId}/reopen` | Owner reopens a wish and rechecks copies |
| `GET /me/notifications` | Own match inbox, with current copy/wish state |
| `POST /notifications/{notificationId}/read` | Preserve the first read timestamp |

State-changing routes derive user/campus from authenticated context and stored records. Foreign actions return 404; foreign/malformed cursors return 400. Notes and names are React text, never injected HTML. A repeated title/author wish is unique per reader/campus; changing its note through a duplicate post is not supported.

Local demo mode mirrors these flows in browser storage and remains explicitly labeled; it does not model real DynamoDB concurrency.

## Verification commands

```powershell
npm run typecheck
npm test
npm run test:discovery
npm run test:web
```

The live discovery script uses the two existing showcase accounts and temporary unique-title wishes/copies. It checks existing/new matches, stream delivery without read repair, normalization, ownership, author/self exclusions, read preservation, reservation availability, close/reopen and cursor isolation. It closes and removes its own test wishes, notifications, copies and loan, leaving showcase accounts intact. Evidence is written to `artifacts/discovery-verification.json`.

## Deployed verification — 18 December 2026

- Backend stack and frontend deployed successfully to the existing AWS account and live CloudFront URL.
- All 63 automated tests across six files passed, including 14 discovery tests. Frontend/infrastructure TypeScript checks and production build passed.
- All 10 live discovery checks passed; `cleanupComplete` is true. Seven hosted-web checks passed.
- All five pre-existing copies were backfilled with title-index keys. The index is ACTIVE. The initial readiness failure was diagnosed, its isolated fixture removed, and matching rerun successfully. Saved-wish handling now tolerates this infrastructure transition.
- Hosted browser posted the demo reader's Snow Queen wish, received an existing-copy match, opened the copy and persisted its read state after reload. Close/reopen worked.
- Browser followed the demo librarian's Hobbit wish through **I have this book**, confirmed title/author prefill and published a clearly labeled demo copy. A separate authenticated inbox check confirmed the librarian received its actionable Hobbit match.
- Mobile 390 px page and prefilled listing dialog had matching client/scroll widths (375 px and 326 px respectively). Desktop page also had equal client/scroll widths (1265 px).
- Two showcase wishes, their match notifications, and the sixth labeled demo copy remain for presentation. Test-run fixtures were removed; the real user's account/profile was not changed.
