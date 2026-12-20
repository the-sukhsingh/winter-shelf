# Notification preferences

Open Notifications → Notification preferences to choose in-app updates for borrowing requests, pickup updates, return confirmations, loan extensions, waitlist offers, pickup reminders, return reminders, offer-expiry reminders and wishlist matches. All nine categories default to enabled, including existing accounts without saved settings. Save preferences persists the choice across devices. Enable all stages the defaults; Save commits them. Reload settings reloads the latest saved choices, including after a conflicting save from another tab.

Changes apply to new notification deliveries. Existing notifications, their read timestamps and unread status are preserved. Muting notifications never changes Requests, queue membership, exclusive offers, approval rules, pickup plans or due dates. Waitlist offers and their expiry reminders are separate choices. Disabling an offer alert does not disable the offer itself; readers can still claim from My waitlist. There is no email or push delivery.

## API and storage

`GET /me/notification-preferences` returns `{preferences, version}` for the authenticated campus profile. `PUT /me/notification-preferences` accepts the full boolean map plus `expectedVersion`; unknown keys, non-boolean values, forged user IDs and invalid versions are rejected. Conditional updates return 409 for stale versions or unavailable profiles. Preferences are stored on the Users record as `notificationPreferences`, `notificationPreferencesVersion` and `notificationPreferencesUpdatedAt`. Display-name saves update only profile fields, preserving concurrent preference edits. No new DynamoDB table is required.

## Delivery

The API, discovery stream, waitlist worker and loan reminder worker use the same notification-aware DynamoDB adapter. It consistently reads each recipient’s current campus profile before notification inserts, without a cache across sends. It removes only disabled notification inserts; loan, book and membership writes and all transaction conditions are preserved. Two-party reminders evaluate each party independently. Read errors propagate for retry rather than sending an unwanted notification. Existing reminders remain scheduled and consult preferences at execution; re-enabling a category applies to future deliveries without rebuilding schedules.

A preference save and an already-running delivery are not one transaction. A delivery that read settings just before a save can finish using that snapshot. Notification transactions retain existing idempotency and read-state guards. Wishlist repair can create a new match after re-enabling matches when the reader refreshes their wishlist. Local demo deliveries are checked when views are opened or refreshed and remember their accepted/suppressed decisions in that browser.

The two new API routes use the existing Cognito JWT authorizer. Discovery and loan-reminder workers gain read-only access to Users; existing notification and scheduler permissions remain scoped to their existing resources.

## Verification

Run `npm run test:preferences` for isolated live preference tests. The suite checks private persistence, strict validation, stale saves, muted lifecycle updates, due reminders, wishlist matches, waitlist holds, actual scheduled reminder suppression, independent re-enabling, recipient isolation and completed approval/pickup/return. Temporary fixtures and synthetic peer accounts are registered before use; original demo preferences are restored on exit and during cleanup. The user’s real account is not modified.

For browser verification, run `node scripts/verify-waitlist-offers.mjs --preferences --keep`; afterwards run `node scripts/verify-waitlist-offers.mjs --preferences --cleanup`. Reports are stored in `artifacts/notification-preferences-verification.json` and browser verification metadata. No credentials or pickup codes are included in reports.
