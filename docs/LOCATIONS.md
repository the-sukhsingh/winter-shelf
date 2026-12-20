# City and area shelves

Readers save a state, city, and optional area/neighborhood in their profile. The city becomes their default browsing location. The location browser accepts a state alone for state-wide browsing, a state and city for city browsing, or all three for area browsing. Its applied values are included in the URL for sharing and reloads. Personal shelves, requests, notifications, and waitlists remain personal across all locations.

Each physical copy stores its own `location` independently of the owner profile. The listing form starts with the owner location and permits a different location. Public cards show area, city, and state. Pickup spots are still public: enter a public meeting place, never a residential address. Existing private pickup proposals and agreements continue to work.

Wishes snapshot the profile location when posted. Matching copies must be in that state and city, and in that area if the wish specifies one. Broadening catalog browsing does not broaden alerts for an existing wish. Profile moves do not move existing copies or wishes. Close an old wish and post a new one after moving. The local wish board follows the applied browse scope; personal wishes remain accessible regardless of scope.

## Existing data

No locations are guessed from the former campus ID. Existing readers are prompted to complete their profile location at sign-in. Old copies remain on My shelf and retain all loan and waitlist data, but do not appear in geographic search until their owner opens the copy and saves its location. Location changes require an available copy with no active loan or waitlist hold. Finish existing loans before relocating those copies. Old wishes remain in My wishlist; close them and post new wishes after saving a profile location.

The existing `campusId` / `CAMPUS_ID` is retained only as a deployment boundary. Do not change its deployed value during this migration: historic loans, reservations, notifications, and queues still reference it. Cities are discovery filters, not access-control boundaries: signed-in readers within the deployment may request copies in another city and arrange collection. Shipping, distance calculations, verified residence, moderation/reporting, and address directories are outside this change. Date calculations continue using the existing India time zone.

## API and indexes

`PUT /me` requires `{ displayName, location: { state, city, area? } }`. `POST /books` accepts `location`, or uses the owner profile location when omitted; one of these must contain a valid location. `PUT /books/{copyId}/location` accepts `{ state, city, area? }` with atomic owner/deployment/availability guards.

`GET /books` and `GET /wishes` require `state`, and accept optional `city`, `area`, and `cursor`. An area requires a city. `/me/books`, `/me/wishes`, and personal inbox APIs do not need geographic filters. API resource IDs, owners and deployment boundaries remain server-controlled.

BookCopies and Wishes each add one `stateKey-createdAt` GSI. The state key includes the deployment identifier; city and area keys are normalized filters. This requires no table scans and adds only one GSI per existing table per deployment. Pagination evaluates up to 24 index entries before city/area filtering: a page may be empty with a next cursor. Continue loading to search further. This trades query cost at high state volume for a small compatible infrastructure change; dedicated city/area indexes can be added later if needed.

Names are trimmed, Unicode-normalized, case-insensitive and whitespace-normalized for matching. Use consistent spellings (Mumbai and Bombay are not aliases in catalog partition keys). There is no authoritative state/city directory. Profiles save geographic labels; listings also store a public area/city center for [Near me](NEARBY.md), never owner device coordinates.

## Use my location

Browsing, profile, listing, and copy-location forms offer an optional **Use my location** button. Detection starts only after clicking: the browser requests permission using `getCurrentPosition` on HTTPS (or localhost), with `maximumAge: 0`, a 12-second position timeout and a 25-second overall permission/position watchdog. No ongoing tracking is started. The current coordinates go directly from the browser to BigDataCloud's key-free client-side reverse-geocoding service; this disclosure and the provider privacy link appear beside the button. This third party receives the browser's coordinates and IP address. No coordinates are sent to the Winter Shelf backend, persisted in application storage, or put in the application URL.

The response prefills state, city (or town/village), and an optional distinct locality as area. It never saves a profile, publishes a book, or applies a browse filter automatically. Review or edit the fields, then use the ordinary Save or Browse action. Area detail is best-effort and provider names may differ from existing manual entries. A book can still be listed in a different city from its owner's current position.

Manual entry is always available. Permission denial, unsupported browsers, unavailable positions, slow responses, malformed results, IP-only guesses and provider errors leave existing fields intact with an actionable message. Cancel detection or type into a location field to abort pending work; late callbacks cannot overwrite manual edits. There is no automatic IP lookup if permission is denied. Closing a form cancels pending work too.

Provider documentation: [client-side reverse-geocoding API](https://www.bigdatacloud.com/docs/free-api/free-reverse-geocode-to-city-api), [fair-use policy](https://www.bigdatacloud.com/docs/article/fair-use-policy-for-free-client-side-reverse-geocoding-api), [privacy policy](https://www.bigdatacloud.com/privacy-and-cookie-policy). The service is called only from the device supplying its live, consented position. Tests mock both geolocation and the provider; automated tests never send fabricated or stored coordinates to the live endpoint. This change is frontend-only and needs no AWS table, index, API route or API-key changes.

## Validation and deployment

### Manual location autocomplete

All four location forms offer keyboard-accessible autocomplete. Suggestions cover India, begin after two characters and a 450 ms pause, and allow arrow keys, Enter, Escape and pointer selection. City suggestions require a state; area suggestions require a state and city. Editing a state clears its dependent city and area; editing a city clears its area. Inputs remain freely editable, so an unavailable or missing suggestion never prevents manual entry. Detection with **Use my location** still fills all three fields together.

The application serves suggestions through two stateless public endpoints, `GET /locations/suggestions?field=state|city|area&q=...&state=...&city=...` and `POST /locations/selection` with `{field,id,state?,city?}`. They are intentionally available before sign-in and cannot read user profiles, books or other application tables. A separate Lambda has access only to Amazon Location's Autocomplete, Geocode and GetPlace operations in the deployment region. Each route is throttled to 3 requests/second with burst 6; no Lambda concurrency is reserved, so the stack works in accounts with a minimum unreserved concurrency quota. Existing account and book routes still require authentication. The stage explicitly depends on both lookup routes so throttling is applied after they exist.

Amazon Location receives typed place names and parent locations through this backend. It is not given GPS coordinates or user identities for suggestions. Results are scoped by parent bounds and independently checked against state/city labels; common legacy names such as Bombay/Mumbai and Bangalore/Bengaluru are recognized when checking scope. City bounds are expanded for suburb discovery, then city membership is checked on each result. The service suggests geographic area names, never street addresses. Coverage and local names are provider-dependent; continue typing manually if a location is missing.

Autocomplete responses use `IntendedUse=SingleUse` and are not cached or persisted. Selecting a result makes a GetPlace call with `IntendedUse=Storage` before its chosen label is supplied to the form. Only parent bounds obtained via Geocode with `IntendedUse=Storage` are cached, for up to 10 minutes and at most 100 parents per warm Lambda. No automatic profile or listing save occurs. These calls use Amazon Location's metered Places APIs under the existing AWS account; keys and AWS credentials are never exposed in the browser. See [AWS intended-use documentation](https://docs.aws.amazon.com/location/latest/developerguide/places-intended-use.html).

Run `npm run test:autocomplete` after backend deployment for stateless live checks, then publish the frontend and run `npm run test:web`. Automated coverage checks strict hierarchy validation, region/city exclusion, deduplication, storage intent, manual fallback, cancellation and stale-scope keys. Real dropdown keyboard/pointer behavior should also be checked in the published page.

Run `npm run typecheck`, `npm test`, `npm run build`, and `npm run synth`. Location tests cover hierarchy validation, state queries, city/area filtering, empty-page continuation, foreign-state cursors, independent listing locations, matching boundaries and conditional migration ownership.

Deploy infrastructure before publishing the new frontend; wait for both new indexes to become active. Then deploy the frontend. In two browser accounts, save locations in the same state but different cities, list books, check city/area narrowing and state-wide visibility, borrow across cities, and verify wishes only match their saved locations. Run `npm run demo:prepare` again to give existing demo accounts explicit sample locations before cloud fixture checks. Local checks do not establish that this version has been deployed or verified against AWS.
