# Day 1 acceptance checklist

## Local demo

- [ ] Open the app at desktop and narrow mobile widths.
- [ ] Search by title and author; filter by category; clear the filters.
- [ ] Open a book and inspect condition, pickup spot, and availability.
- [ ] Choose a demo identity and create a display name.
- [ ] Add a book with a small photo; verify it appears in My shelf.
- [ ] Sign out, choose the other demo identity, and see the shared listing.

## AWS integration

- [x] Synthesize and review the CDK stack.
- [x] Deploy in the intended AWS account and region.
- [x] Generate frontend environment settings from the stack outputs.
- [x] Sign up with an email address you control; verify its code.
- [ ] Sign out and sign back in.
- [x] Create a profile and publish a book with a photo.
- [x] Open My shelf and verify the owner listing.
- [ ] Sign up a second account in another browser and see the listing.
- [x] Verify unsupported image types and files over 5 MB are rejected.
- [x] Check a private S3 object URL without a signature does not expose a photo.
- [ ] Configure Amplify Hosting, redeploy backend CORS with the hosted origin, and repeat the cloud flow there.

## Day 2 handoff

Implemented in [DAY-2.md](DAY-2.md): Loans table, request/approval/decline/cancellation endpoints, and conditional DynamoDB transactions with one active reservation per physical copy.
