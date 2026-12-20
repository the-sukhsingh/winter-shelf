# Day 4 — polish and launch

## UI

| Before | After | Why |
| --- | --- | --- |
| Small catalog metadata and form labels | Larger type and darker secondary text | Easier to read on phones and a presentation screen |
| Decorative three-line introduction | Numbered request, pickup and return steps | Explains the complete exchange |
| Narrow date columns on phones | Stacked form fields below 600 px | Prevents date controls overflowing the dialog |
| Small buttons and generic browser icon | 44 px primary controls, focus rings, skip link and book favicon | Better touch and keyboard navigation |
| Cover photos cropped to fill | Photos contained in the cover area | Keeps title and author visible |

## Hosting

CDK creates a dedicated private S3 frontend bucket and a CloudFront distribution with origin access control, HTTPS redirects and security headers. It adds the exact CloudFront origin to API and photo-bucket CORS while preserving local development origins. Authentication and photo privacy remain enforced.

```powershell
# Provision/update infrastructure:
cd infra
..\node_modules\.bin\cdk.cmd deploy WinterShelf --outputs-file ../cdk-outputs.json --require-approval=never
cd ..
# Configure, build, upload and invalidate the frontend:
npm run deploy:web
# Prepare the showcase (credentials saved only to ignored .env.demo):
npm run demo:prepare
npm run demo:check
```

The publisher derives public frontend config from CDK outputs and builds before uploading. Hashed assets are cached for one year; index.html revalidates and is invalidated on deployment. Old hashed assets are retained to support already-open tabs. Other static files use a five-minute browser cache. Retained hosting resources must be cleaned up explicitly if the project is retired.

The previous Amplify configuration is an optional alternative. The active deployment uses CloudFront and S3; no Git connection or Amplify Hosting app is required.

See [DEMO.md](DEMO.md) for the pitch, three-minute walkthrough, architecture, rehearsal instructions and submission copy.

## Deployment and verification — 18 December 2026 (India)

Live URL: https://dv55655129e06.cloudfront.net

- WinterShelf CloudFormation update completed; CloudFront distribution deployed.
- 49 automated tests passed; frontend and infrastructure TypeScript checks passed.
- Production build passed. Final build also includes campus-time request timestamps.
- 32 live AWS borrowing/security/concurrency checks passed; temporary suite fixtures were removed.
- 7 hosted-web checks passed: HTTPS page, security headers, correct build configuration, asset/HTML caching, denied direct S3 access, authenticated API and exact-origin preflight.
- Both showcase accounts authenticated via SRP; profiles, catalog and hosted-origin API CORS passed.
- Browser at the hosted URL: demo sign-in, five-book catalog, title search, photo upload, image decoded at 240 × 340, persisted listing after reload, request creation and cancellation succeeded.
- Local browser checked desktop and 390 px mobile layouts. Mobile listing dialog has equal client/scroll widths (326 px), confirming the date-field overflow fix.

The two showcase accounts, four seeded copies, fifth uploaded-photo copy and cancelled rehearsal request remain intentionally for the presentation. Real user account/profile was not modified. Email verification was tested earlier with the user's real email; showcase admin provisioning does not claim to retest email delivery. No event submission or demo video recording was performed.
