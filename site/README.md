# Ledger documentation site

A [VitePress](https://vitepress.dev) site, published to GitHub Pages at <https://aurimasniekis.github.io/go-ledger/> by `.github/workflows/pages.yml`. Layout, screenshot pipeline and deploy flow: [ADR-0086](../docs/decisions/0086-documentation-site.md).

```sh
make docs-install        # pnpm install --frozen-lockfile
make docs-build          # build into site/.vitepress/dist; broken links and screenshot problems fail the build
cd site && pnpm dev      # local preview with hot reload
```

- The VitePress source is this directory: `index.md` and the sections `guide/`, `operators/`, `reference/`, `security/`, `development/`, plus `.vitepress/` (configuration and theme) and `public/`.
- Guide pages are written for the site and link to `docs/`; operations, backup, authentication and OIDC include the engineering docs with `<!--@include: ../../docs/X.md-->`, so do not use raw angle brackets outside code in those docs. The decisions index is generated from `docs/decisions` at build time.
- Money, freshness and matching claims follow `docs/`. When behaviour changes, change the page too.

## Screenshots

`public/screenshots` holds WebP (inventory: [docs/SCREENSHOTS.md](../docs/SCREENSHOTS.md)) images of the real UI in light and dark, from the offline end-to-end harness: the real binary, a throwaway database, a simulated bank and invented data. No real bank data, credential or secret is involved.

```sh
make web-install docs-install
(cd web && pnpm exec playwright install chromium)
make docs-screenshots    # builds bin/ledger, runs site/scripts/screenshots.mjs and rewrites the images
```

Commit the changed images with the change that caused them. Dates in the images are relative to the day the script runs. On hosts where Chromium needs `--single-process`, set `PLAYWRIGHT_SINGLE_PROCESS=1`. Where Chromium's sandbox is unavailable, set `SM_CHROMIUM_ARGS` to extra space-separated Chromium arguments (see [CONTRIBUTING.md](../CONTRIBUTING.md)).

## Adding a screenshot

Add an entry to `screens` in `scripts/screenshots.mjs` (a path and a locator that is visible only when the data has loaded) and a row to `docs/SCREENSHOTS.md`, run the target, and use `<Shot name="..." alt="..." caption="..." />` in a page. It shows the light or dark image to match the site's theme.
