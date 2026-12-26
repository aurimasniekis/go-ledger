# Ledger developer entry points. Run `make help` for the list.
GO       ?= go
GOLANGCI ?= golangci-lint
BIN_DIR  ?= bin
BINARY   := $(BIN_DIR)/ledger
VERSION  ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
LDFLAGS  := -X main.version=$(VERSION)
GORELEASER_VERSION ?= v2.20.3

.PHONY: help docs-install docs-build docs-screenshots web-install web-lint web-typecheck web-test web-build web-check build-full e2e fmt fmt-check vet lint test test-nocgo build config-examples workflow-policy licences licences-test demo-test ci-split-check release-check release-dry-run check clean

help: ## list the targets
	@grep -E '^[a-zA-Z_-]+:.*## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*## "}; {printf "  %-10s %s\n", $$1, $$2}'

fmt: ## rewrite Go files with gofmt -s
	gofmt -s -w .

fmt-check: ## fail when any Go file is not gofmt -s clean
	@out=$$(gofmt -s -l .); if [ -n "$$out" ]; then echo "not gofmt -s clean:"; echo "$$out"; exit 1; fi

vet: ## go vet
	$(GO) vet ./...

lint: ## golangci-lint with .golangci.yml
	$(GOLANGCI) run ./...

# cmd/ledger opens hundreds of databases; under -race on a loaded machine it ran
# near go test's default 10m timeout before the migrated-database seed
# (cmd/ledger/testmain_test.go). internal/store took about 17 minutes of a full
# -race run on the hosted runner, so the limit for one package is 25m. CI runs the
# set in parts with its own, lower limit (.github/workflows/ci.yml).
TEST_TIMEOUT ?= 25m
# CI narrows these two to run one part (scripts/ci/go-test-part.sh). Left alone,
# make test runs every test.
TEST_PKGS ?= ./...
TEST_FLAGS ?=

test: ## offline unit tests with the race detector
	$(GO) test -race -timeout $(TEST_TIMEOUT) $(TEST_FLAGS) $(TEST_PKGS)

test-nocgo: ## run the store tests with CGO_ENABLED=0 (pure-Go SQLite driver, ADR-0003)
	CGO_ENABLED=0 $(GO) test -count=1 ./internal/store/...

build: ## build every package and bin/ledger with the version from git, pure Go (CGO_ENABLED=0)
	CGO_ENABLED=0 $(GO) build ./...
	CGO_ENABLED=0 $(GO) build -trimpath -ldflags "$(LDFLAGS)" -o $(BINARY) ./cmd/ledger
	@$(GO) version -m $(BINARY) | grep -q 'CGO_ENABLED=0' || { echo "$(BINARY) was not built with CGO_ENABLED=0"; exit 1; }

config-examples: ## regenerate config.example.yaml, .env.example and config.schema.json from the config definition
	$(GO) test ./internal/config -run 'TestExamplesInSync|TestSchemaInSync' -update

licences: ## regenerate docs/licences.md, NOTICE and THIRD_PARTY_LICENSES.md (needs web/node_modules; TF_DIR and TF_SOURCE refresh the provider inventory, otherwise the committed one is kept)
	node scripts/licences/generate.mjs $(if $(TF_DIR),--tf-dir "$(TF_DIR)" --tf-source "$(TF_SOURCE)")

licences-test: ## offline tests of the licence generator helpers, plus drift of THIRD_PARTY_LICENSES.md from the compiled Go set and production web set
	node --test scripts/licences/generate.test.mjs

workflow-policy: ## workflow permission policy: the negative fixtures must be rejected, then .github/workflows must pass
	sh scripts/check-workflow-permissions.sh --self-test
	sh scripts/check-workflow-permissions.sh .github/workflows

ci-split-check: ## the parts CI splits the tests into run every test once, and the part counts agree (runs no test)
	sh scripts/ci/go-test-part.sh --self-test

release-check: ## validate .goreleaser.yaml with the version the release workflow pins
	$(GO) run github.com/goreleaser/goreleaser/v2@$(GORELEASER_VERSION) check

release-dry-run: ## snapshot release without publishing (binaries, archives, checksums, SBOMs, images); needs syft on PATH
	$(GO) run github.com/goreleaser/goreleaser/v2@$(GORELEASER_VERSION) release --snapshot --clean --skip=publish

web-install: ## install frontend dependencies from the lockfile (pnpm)
	cd web && pnpm install --frozen-lockfile

web-lint: ## eslint
	cd web && pnpm lint

web-typecheck: ## tsc --noEmit
	cd web && pnpm typecheck

web-test: ## Vitest and Testing Library (WEB_TEST_ARGS adds Vitest flags; CI passes --bail=5)
	cd web && pnpm test $(WEB_TEST_ARGS)

web-build: ## build the frontend into internal/web/dist (embedded by the Go binary)
	cd web && pnpm build

web-check: web-lint web-typecheck web-test web-build ## every frontend check, then the production build

build-full: web-build build ## build the frontend, then bin/ledger with it embedded

docs-install: ## install the documentation site's dependencies from its lockfile (pnpm)
	cd site && pnpm install --frozen-lockfile

docs-build: ## build the VitePress documentation site into site/.vitepress/dist (ADR-0086)
	cd site && pnpm build

docs-screenshots: build-full ## regenerate the site's screenshots from the offline harness (needs web-install, docs-install and: cd web && pnpm exec playwright install chromium)
	cd site && pnpm screenshots ../$(BINARY)

demo-test: build ## tests of the demo data scripts in demo/ against the built binary (needs Node.js 24)
	LEDGER_BIN="$(abspath $(BINARY))" node --test demo/*.test.mjs

e2e: build-full ## Playwright against the built binary (needs: pnpm exec playwright install chromium)
	cd web && E2E_LEDGER_BIN=../$(BINARY) pnpm test:e2e $(E2E_ARGS)

check: fmt-check vet lint test test-nocgo licences-test web-check build demo-test workflow-policy ci-split-check ## everything the checks need, in order

clean: ## remove build output
	rm -rf $(BIN_DIR)
