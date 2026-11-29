# Ledger documentation site

A [VitePress](https://vitepress.dev) site, published to GitHub Pages at <https://aurimasniekis.github.io/go-ledger/> by `.github/workflows/pages.yml`. Layout, screenshot pipeline and deploy flow: [ADR-0086](../docs/decisions/0086-documentation-site.md).

```sh
make docs-install        # pnpm install --frozen-lockfile
make docs-build          # build into site/dist; dead links fail the build
cd site && pnpm dev      # local preview with hot reload
```

- `content/` is the VitePress source: pages, `.vitepress/config.mts`, the theme (`.vitepress/theme`) and `public/`.
- The pages are a user guide. They summarise and link to the reference pages in `docs/`; they do not copy them. The decisions index is generated from `docs/decisions` when the site is built.
- Money, freshness and matching claims follow `docs/`. When behaviour changes, change the page too.

## Screenshots

`content/public/screenshots` holds WebP images of the real UI in light and dark, from the offline end-to-end harness: the real binary, a throwaway database, a simulated bank and invented data. No real bank data, credential or secret is involved.

```sh
make web-install docs-install
(cd web && pnpm exec playwright install chromium)
make docs-screenshots    # builds bin/ledger, runs site/scripts/screenshots.mjs and rewrites the images
```

Commit the changed images with the change that caused them. Dates in the images are relative to the day the script runs. On hosts where Chromium needs `--single-process`, set `PLAYWRIGHT_SINGLE_PROCESS=1`.

## Adding a screenshot

Add an entry to `screens` in `scripts/screenshots.mjs` (a path and a locator that is visible only when the data has loaded), run the target, and use `<Screenshot name="..." alt="..." />` in a page. It shows the light or dark image to match the site's theme.
