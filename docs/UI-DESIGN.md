# Winter Shelf UI redesign

## Skills used

- `find-skills`: searched `npx skills find "frontend design"`.
- [Anthropic frontend-design](https://github.com/anthropics/skills/blob/main/skills/frontend-design/SKILL.md): read and applied directly for subject-specific visual direction, type, restraint and critique. No global skill installation required.
- Installed `emil-design-eng`: interaction feedback, focus, restrained animation and responsive details.
- Installed `web-design-guidelines`: reviewed the bundled guidelines for controls, images, forms, content and accessibility.

## Direction

A winter reading room: cold outdoor light, ink-blue library signage and book jackets as the primary visual content. The feature panel uses an actual available listing, with a decorative book still life when the catalog is not loaded. No invented community counts or testimonials.

| Token | Value | Use |
| --- | --- | --- |
| Ink | #1c3445 | Text, navigation, primary actions |
| Frost | #f5f8fa | Page background |
| Paper | #ffffff | Book cards and dialogs |
| Window | #dbe7ed | Reading-room feature |
| Slate | #60717d | Secondary text |
| Bookmark | #bd442c | Restrained brand accent |

Bitter supplies bookish display typography; DM Sans handles controls and metadata. Content is left aligned, with one featured book opposite the opening copy and a quieter catalog below it. On mobile the feature stacks below the introduction and the catalog keeps two columns.

```text
Brand     Explore / My shelf / Requests       Account / List
Opening copy + actions          Actual featured copy
Find a book      Exchange      Return
Catalog heading                         Refresh
Search                     Available now / Sort
Category tabs                              Count
Book       Book       Book       Book
Share a book invitation
```

## Changes

| Before | After | Why |
| --- | --- | --- |
| Cream-and-green landing page with decorative books | Frost-and-ink reading room with a real featured copy | Makes the catalog part of the opening experience |
| Small floating book metadata | Contained cards with pickup spot and owner | Makes each physical copy easier to assess |
| Category select only | Category tabs, availability filter and sorting | Quicker discovery and easier comparison |
| Filters reset on reload | Query/category/availability/sort reflected in URL | Preserves a reader's search context |
| Uneven book card heights | Aligned cards and flexible metadata | Keeps the collection easier to scan |
| Requests as an undifferentiated list | Loaded-request summary and borrowing progress | Makes the current state and next handover clearer |
| Repeated stylesheet overrides | One stylesheet organized by screen and breakpoint | Simplifies future adjustments |

Existing authentication, upload, reservation and handover behavior remains connected to the same AWS backend. Category filters and sorting apply to loaded pages, as disclosed in the app. The featured copy can change as availability changes. There is no editorial recommendation system.

## Verified on 18 December 2026

- Frontend and infrastructure TypeScript checks passed; the final publisher rebuilt/typechecked the frontend successfully.
- Published to the existing CloudFront website at https://dv55655129e06.cloudfront.net.
- Desktop (1280 px) and mobile (390 px) browser review covered catalog, forms and borrowing workspace.
- Mobile document width matched scroll width (375 px); listing dialog client/scroll widths matched (326 px).
- Category tabs selected the expected book; title sort produced alphabetical order; availability control worked.
- Query, category, availability and sort survived a full hosted-page reload.
- Empty search recovery restored all five demo books.
- Featured-book detail opened correctly. A live demo request updated the summary to one awaiting approval and displayed the Requested → Approved → Picked up → Returned timeline.
- Cancelling that request restored the summary to zero awaiting approval. The cancellation remains as demo history; no reservation remains.
- Existing cover photo remained visible in the redesigned catalog.

No backend handler or infrastructure changes were needed for this redesign. Prior AWS transaction/security checks remain documented separately; this pass tested the changed frontend behavior.
