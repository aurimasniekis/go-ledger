# ADR-0073: Licence report, NOTICE and third-party licence texts

Status: Accepted (2026-11-29)

## Context

Ledger is Apache-2.0. Its binary compiles 29 third-party Go modules and its embedded UI bundles 97 production npm packages.
Several of them carry NOTICE files (Apache-2.0 section 4(d) requires their notices to travel with a redistribution), and
ADR-0003 requires third-party licence texts to ship with binaries and images. The release configuration was waiting for
this audit (OP4). The terraform provider is a separate repository whose licences matter for the same decision.

## Decision

1. **Report**: docs/licences.md lists every Go module (compiled and module-graph-only), every web lockfile package
   (production and development) and the modules named in the terraform provider's go.mod, with the licence of each.
2. **Generator**: scripts/licences/generate.mjs produces the report, NOTICE and THIRD_PARTY_LICENSES.md from go list,
   the module cache, go-licenses v2.0.1 (pinned, run with go run) and pnpm licenses. It is run with make licences.
   Its helpers are tested offline by make licences-test, which is part of make check.
3. **Outputs**: NOTICE reproduces the NOTICE texts of compiled modules (go-pulse, go-oidc, yaml.v3). THIRD_PARTY_LICENSES.md
   reproduces copyright notices and licence texts for the compiled Go modules and the production web packages.
   Both are listed in the release archives (.goreleaser.yaml).
4. **Compatibility rule**: a licence is incompatible when it cannot be distributed with Apache-2.0 code under its own
   terms. None of the compiled or production licences is. MPL-2.0 modules are file-level copyleft: they are reported, not
   blocked, and remain the open decision for the terraform provider.

## Why

- Generated outputs stay in step with go.mod, go.sum and the lockfile; a hand-maintained list would drift.
- Two readings of the Go set (LICENSE files and go-licenses) agree; the report shows both, so a mismatch is visible.
- Archives carry the texts now, because they are cheap to ship and ADR-0003 requires them.

## Consequences

- Re-run make licences after changing go.mod, go.sum or web/pnpm-lock.yaml and commit the result. make licences-test runs
  in make check and includes a drift test: THIRD_PARTY_LICENSES.md must list exactly the compiled Go modules (union over
  the release targets, CGO_ENABLED=0) and the production web packages plus the bundled build output allowlist, so a
  dependency bump that changes either set fails the gate until the files are regenerated. The generated files carry no
  date, so a re-run with unchanged inputs is byte-identical. Without --tf-dir the committed provider inventory is kept.
- The Docker image carries LICENSE, NOTICE and THIRD_PARTY_LICENSES.md under /usr/share/doc/ledger/ (Dockerfile COPY;
  dockers_v2.extra_files in .goreleaser.yaml), as ADR-0003 requires.
- The web bundle was not built or inspected by this audit; the production set comes from the lockfile plus a small
  allowlist of build tools whose code lands in the bundle (tailwindcss, vite, rolldown).
- Licence classification is by text patterns, not an SPDX scanner; unknown licences are reported as UNKNOWN.
