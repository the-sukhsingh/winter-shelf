# Winter Shelf

A local book exchange with city and area shelves and state-wide browsing. See [location setup and migration](docs/LOCATIONS.md). Includes a responsive catalog, email signup and verification, profiles, book listings and private photos, requests and reservations, pickup codes, owner-confirmed returns, mutually agreed pickup times and locations, due-date tracking, a local wish board, personal wishlists, in-app book-match notifications, per-copy journeys with post-return reader notes, FIFO waitlists with 24-hour offers, in-app reminders before offers expire, and [notification preferences](docs/NOTIFICATION-PREFERENCES.md).

[Near me](docs/NEARBY.md) adds 5, 10 and 25 km discovery using approximate listing area/city centers. The reader's precise position stays in the browser.

Conditional DynamoDB transactions protect reservations, pickups, and returns. The winter break dates are selected by the listing owner; there is no campus calendar integration. See [Day 2](docs/DAY-2.md) and [Day 3 behavior and checks](docs/DAY-3.md). Book-match alerts are available in-app. Email/push reminders are not implemented. See [wishlist behavior and verification](docs/WISHLISTS.md), [pickup coordination](docs/PICKUP-COORDINATION.md), and [book journeys](docs/BOOK-JOURNEY.md).

## Run locally

Requires Node.js 22.12 or newer on a supported LTS release, and npm. Configure Amplify Hosting to use Node.js 22 as well.

```powershell
npm install
npm run dev
```

Open http://127.0.0.1:5173. Without AWS configuration, the app runs in a clearly labeled **local demo** with sample books and two sample identities. Listings and profiles persist in browser localStorage. No real authentication takes place in demo mode. Switch demo identities to check that another reader can see a listing. Demo data is confined to this browser and is separate from cloud data. Large demo photos may exceed browser storage; use small images.

For a clean demo, remove the `winter-shelf-demo-v1` localStorage entry in browser developer tools.

## Architecture

```text
React / CloudFront + private S3 -> Cognito email authentication
                       -> API Gateway HTTP API (Cognito JWT authorizer)
                          -> TypeScript Lambda
                             -> DynamoDB Users + BookCopies + Loans + Wishes + Notifications + BookJourney + Alerts + Waitlist
                             -> Private S3 photos (presigned POST / GET)
```

CDK creates the API, Cognito user pool and browser client, eight DynamoDB tables and indexes, private S3 bucket, permissions, and CloudWatch logs. CDK also provisions CloudFront HTTPS hosting backed by a dedicated private S3 bucket. Run `npm run deploy:web` after infrastructure deployment to publish the frontend. See [Day 4](docs/DAY-4.md) and the [hackathon demo guide](docs/DEMO.md).

## Deploy the AWS backend

AWS credentials and deployment permissions are required. Deployment provisions billable AWS resources. Use a sandbox account and a budget alert. Choose your intended profile and region before deploying.

```powershell
aws sts get-caller-identity
# First CDK deployment in this account/region only:
npm run bootstrap -- aws://YOUR_ACCOUNT_ID/ap-south-1
npm run synth
npm run deploy
npm run configure:web
npm run dev
```

The deploy script writes `cdk-outputs.json` at the workspace root. `configure:web` creates `apps/web/.env.local`. These frontend settings are public resource identifiers, not AWS secret keys. Never place AWS access keys in Vite environment variables.

Optional profile selection in PowerShell:

```powershell
$env:AWS_PROFILE = 'your-sandbox-profile'
$env:AWS_REGION = 'ap-south-1'
```

CDK defaults to `ap-south-1`. The configured campus ID remains an internal deployment boundary for compatibility. Profiles and physical copies now have independent state, city, and optional area locations. Location is self-declared; email verification confirms email access only.

### Optional alternative: Amplify Hosting

1. Push this project to a Git repository and connect it in Amplify Hosting as a monorepo; select `apps/web` as the app root. Use the checked-in `amplify.yml`.
2. Add the outputs as build-time variables: `VITE_API_URL`, `VITE_USER_POOL_ID`, `VITE_USER_POOL_CLIENT_ID`. Rebuild when these change.
3. Once Amplify assigns a URL, add its exact origin to backend CORS and redeploy:

```powershell
npm.cmd run deploy -- --context="webOrigins=http://localhost:5173,http://127.0.0.1:5173,https://YOUR_BRANCH.YOUR_APP.amplifyapp.com"
```

4. Verify signup using an email address you control. Enter the emailed code, sign in, create a display name, and list a book with a photo.
5. Use a second browser/account to confirm it can see the book and its details. Cloud mode contains no seeded demo books.

On Windows, use `npm.cmd` when forwarding flags with `--`; PowerShell's `npm.ps1` wrapper can consume those flags before CDK receives them.

The AWS managed Cognito email sender has limited delivery quotas; configure SES when moving beyond a small pilot. No OAuth callback URLs are needed: the app uses Cognito SRP directly through Amplify Auth.

## Database

### Users

- Partition key: `userId` (Cognito `sub`).
- Fields: `displayName`, `campusId` (set by backend), `createdAt`.
- Profiles are saved after the first sign-in. Only `/me` can read or write a profile.

### BookCopies

- Partition key: `copyId` (UUID generated once per listing form, conditional create).
- Fields: `ownerId`, `ownerName` snapshot, `campusId`, `title`, `author`, `category`, `condition`, `pickupLocation`, `availableFrom`, `availableUntil`, optional `photoKey`, `status`, `createdAt`.
- GSI `campusId-createdAt`: legacy deployment catalog, retained for compatibility.
- GSI `stateKey-createdAt`: location catalog, newest first, with normalized city/area filters.
- GSI `ownerId-createdAt`: personal shelf, newest first.
- Each record is one physical copy. Index queries return up to 24 records with an opaque cursor. Index updates are eventually consistent; refresh if a just-published listing has not appeared yet.
- Title/author/category filtering is performed on loaded pages. Load more to search further. No full-text search service is provisioned.

## API

### Loans

- `Loans` partition key: `loanId` (UUID, generated once per submission).
- Fields: `copyId`, `campusId`, `ownerId`, `borrowerId`, owner/borrower display-name snapshots, `titleSnapshot`, `pickupLocation`, `pickupDate`, `dueDate`, `status`, `createdAt`, and transition timestamps. Cancellation also stores `cancelledBy`.
- GSIs: `borrowerId-createdAt`, `ownerId-createdAt`, and `copyId-createdAt`.
- BookCopies gains `activeLoanId` while reserved; cancellation removes it only if it matches the cancelled loan.
- Loan detail reads are strongly consistent and party-scoped. Dashboard lists use eventually consistent GSIs with 24-item pages; refresh to see updates from another reader.
- Duplicate network submissions with the same request ID and payload replay the existing result. Separate submissions with new IDs are distinct pending requests; only one can be approved for a copy.

Account, book, loan and wishlist routes require a valid Cognito access token in `Authorization: Bearer ...`. Stateless, rate-limited location autocomplete and selection endpoints are public so readers can pick a location before signing in; see [location suggestions](docs/LOCATIONS.md).

| Method | Path | Behavior |
| --- | --- | --- |
| GET | `/me` | Current profile or null |
| PUT | `/me` | Save a validated display name |
| GET | `/books?cursor=...` | Paginated state/city/area catalog (state required) |
| POST | `/books` | Create an available physical copy |
| GET | `/books/{copyId}` | Book details within this deployment |
| GET | `/me/books?cursor=...` | Paginated owner listings |
| POST | `/uploads/presign` | Five-minute image upload authorization |
| POST | `/loans` | Create a pending request with pickup and return dates |
| GET | `/loans/{loanId}` | Read a request as its owner or borrower |
| GET | `/me/loans?cursor=...` | My borrowing requests |
| GET | `/me/incoming?cursor=...` | Requests for my books |
| POST | `/loans/{loanId}/approve` | Atomically approve and reserve a copy |
| POST | `/loans/{loanId}/decline` | Decline a pending request |
| POST | `/loans/{loanId}/cancel` | Cancel pending/approved loan; atomically release its reservation |
| POST | `/loans/{loanId}/pickup-code` | Borrower generates a ten-minute handover code |
| POST | `/loans/{loanId}/pickup` | Owner confirms pickup using the borrower’s code |
| POST | `/loans/{loanId}/return` | Owner confirms receipt and releases the borrowed copy |

Ownership and campus come from the authenticated identity/backend configuration. Clients cannot set them. Uploaded photos must use the caller's key prefix and have JPEG, PNG, or WebP content type with size 1 byte–5 MB. Presigned POST enforces size/type metadata; the listing API checks object metadata before publishing. This is not content scanning; image decoding or moderation would be a production extension. Unattached uploaded photos are not automatically deleted yet. Signed read URLs expire after 15 minutes; refresh the catalog to renew them.

## Checks

```powershell
npm run typecheck
npm test
npm run build
npm run synth
```

Automated tests cover backend validation, request authorization, photo ownership, pagination, and infrastructure security properties. Actual email delivery, AWS persistence, S3 CORS, and cross-account browser flows require a deployed stack and the manual two-account check above.

For repeatable live backend checks after deployment:

```powershell
npm run test:cloud
```

This creates three temporary administrator-created test identities without sending email, signs in using Cognito SRP, and verifies the API, persistence, uploads, access boundaries, reservation races, and complete request → approval → pickup → return flow. It also checks code privacy, expiry, guess limits, due-date status, and pickup racing cancellation, then deletes its own fixtures. It writes a credential-free report to `artifacts/cloud-verification.json`. It requires AWS CLI credentials with permission to manage those test identities and fixtures. It does **not** replace the real browser email-signup check.

## Resource cleanup

Tables, the Cognito pool, and the photo bucket use RETAIN so an accidental stack deletion does not erase student data. `cdk destroy` therefore does not remove retained data or stop all related storage charges. Explicitly remove retained sandbox resources through AWS when finished, and delete any Amplify Hosting app separately. Lambda logs have one-week retention.

See [in-app notifications and AWS reminders](docs/NOTIFICATIONS.md) for activity delivery, reminder times, privacy, and live verification.

See [loan extensions](docs/LOAN-EXTENSIONS.md) for borrower requests, owner decisions, transactional deadline updates, and reminder rescheduling.

See [copy waitlists](docs/WAITLIST.md) for ordered memberships, private availability alerts, queue rules, and verification commands.

Waitlists now use [exclusive 24-hour offers](docs/TIMED-OFFERS.md), with protected claims and automatic advancement to the next reader.
