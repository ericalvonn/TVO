# Website widgets

Embeddable widgets for client websites (static sites on Hostinger). Plain
TypeScript compiled by `tsc` into one file each: no framework, no build
dependencies, styles inline inside a Shadow DOM so the host site's CSS can't
break them, themed from the organization's brand tokens.

## Request form (Phase 1)

```html
<div data-pb-request data-org="northside-neighbors" data-form="request-help"></div>
<script src="https://API_HOST/widgets/request.js" async></script>
```

- `data-org` / `data-form`: the organization and form slugs (forms are built by the studio).
- `data-api` (optional): API origin; defaults to where the script was loaded from.

The organization's website must be listed in its widget origins (Studio →
organization → Website widgets), or the browser will refuse the request.

Accessibility: every input has a visible label, errors are listed at the top
and linked to their fields, focus moves to the result, 44px targets, visible
focus, and no motion.

## Website editing (`site.js`)

```html
<script src="https://API/widgets/site.js" data-org="ORG" async></script>
```

Shows the words and photos an organization published from its dashboard (Website), in the spots marked with `data-pb-edit="KEY"` or the class `pb-edit-KEY`. The studio sets up the spots on the client's page (Studio → client → Their website). It sets text, links and pictures only, never HTML.
