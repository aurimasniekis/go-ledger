# Building and testing

```sh
make help         # list the targets
make web-install  # once: install frontend dependencies from the lockfile
make check        # fmt-check, vet, lint, test (race), test-nocgo, licences-test, frontend checks, build, demo-test, workflow-policy
make build-full   # build the web UI into internal/web/dist, then bin/ledger with it embedded
make build        # build bin/ledger
make e2e          # Playwright against the built binary (needs: pnpm exec playwright install chromium)
```

For UI work, `cd web && pnpm dev` runs Vite and proxies `/api` to a Ledger on `127.0.0.1:8080`. Tests are offline: none needs a live bank or model API. [CONTRIBUTING.md](https://github.com/aurimasniekis/go-ledger/blob/main/CONTRIBUTING.md) has the workflow and Conventional Commits; significant tradeoffs are recorded as [architecture decisions](/development/decisions).

## This documentation site

`make docs-install && make docs-build` builds it; the screenshots come from an offline harness (`make docs-screenshots`). See the [site README](https://github.com/aurimasniekis/go-ledger/blob/main/site/README.md) for the screenshot pipeline.
