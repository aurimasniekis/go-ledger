# Releasing Ledger

Design and tradeoffs: [ADR-0018](decisions/0018-release-workflow.md). This page is the operator's checklist.

## What a release produces

- Binaries for linux amd64, linux arm64 and darwin arm64 (pure Go, web UI embedded), as `.tar.gz` archives.
- `checksums.txt` (SHA-256) and SBOMs (syft) for every archive and binary.
- Multi-arch container images (linux/amd64, linux/arm64) at `docker.io/aurimasniekis/ledger`, tagged `<version>` and, for
  stable releases only (no `-rc` or other pre-release suffix), `latest`. The image runs as a non-root user.
- A **draft** GitHub Release that a person reviews and publishes.

The release history is in [CHANGELOG.md](../CHANGELOG.md) (Keep a Changelog, SemVer). The text for each GitHub release is
drafted in [docs/release-notes/](release-notes/), one file per version (`v0.1.0.md` for the first release).

## Steps

1. Land the change on `work` through a reviewed pull request and make sure it is green (`make check`, `make e2e`). The
   release is cut from `main`: the operator merges `work` into `main`, and the tag is created on that `main` commit.
2. Check that the repository secret `DOCKERHUB_TOKEN` (a Docker Hub push token) is set; never print or commit its value.
   The login username is the literal `aurimasniekis`; no username secret exists.
3. Prepare the release in a pull request: in `CHANGELOG.md` move the `Unreleased` entries under the new version with its
   date and update the compare links; update `docs/release-notes/v<version>.md`; run `make release-check`.
4. Rehearse: run the `release` workflow manually (`workflow_dispatch`, on the branch or on `main`). It builds everything
   as a snapshot and uploads `dist/` as an artefact; it publishes nothing.
5. Tag and push (needs the operator's approval): `git tag v1.2.3 && git push <remote> v1.2.3`. The `publish-images` job
   pushes the images and the `github-release` job creates the draft release. There is no approval gate, so anyone who can
   push a `v*` tag starts publishing.
6. Review the draft release (archives, checksums, SBOMs), paste in the release notes from `docs/release-notes/`, and
   publish it.

## Version reporting

`ledger version` (also `--version`) prints `ledger <version>` from `main.version`, set with `-X main.version=` at build
time. GoReleaser sets it from the tag without the leading `v` (tag `v0.1.0` reports `ledger 0.1.0`); `make build` uses
`git describe` (`v0.1.0` on the tag, with a `-dirty` or commit suffix otherwise); a plain `go build` reports `dev`.

## Local checks (offline)

- `make release-check`: validates `.goreleaser.yaml` with the pinned GoReleaser version.
- `make release-dry-run`: snapshot build without publishing (needs `syft` on PATH and, for images, a Docker daemon).
- `make workflow-policy`: the workflow permission policy (part of `make check`).

## Not covered here

The Terraform provider is released from its own repository with its own workflow and signing key.
