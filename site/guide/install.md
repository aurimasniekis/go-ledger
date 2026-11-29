# Install

Ledger is a single binary with the web UI embedded. It needs no other service. Pick one way to get it.

## Release binaries

A tagged release produces `.tar.gz` archives for linux (amd64 and arm64) and macOS (arm64), with `checksums.txt` (SHA-256) and SBOMs, on the [Releases page](https://github.com/aurimasniekis/go-ledger/releases). Verify the checksum, unpack, and put `ledger` on your `PATH`:

```sh
sha256sum --check --ignore-missing checksums.txt
tar -xzf ledger_<version>_linux_amd64.tar.gz
ledger version
```

::: warning Check that a release exists
At the time of writing the release workflow is configured and rehearsed with dry runs; publishing the first release is an operator step. If the Releases page has no release yet, build from source below.
:::

## Container

Multi-architecture images (linux/amd64 and linux/arm64) are published for releases as `docker.io/aurimasniekis/ledger`, tagged with the version (and `latest` for stable releases). The image runs as a non-root user, listens on `:8080` inside the container and keeps its database in `/data`:

```sh
docker run -d --name ledger \
  -p 127.0.0.1:8080:8080 \
  -v ledger-data:/data \
  -e LEDGER_REPORTING_TIMEZONE=Europe/Vilnius \
  -e LEDGER_KEK_FILE=/run/secrets/ledger-kek \
  -v "$PWD/ledger.kek:/run/secrets/ledger-kek:ro" \
  docker.io/aurimasniekis/ledger:<version>
```

The image runs as uid 65532, so that user must be able to read the key file: `chown 65532 ledger.kek && chmod 400 ledger.kek` before starting (the `chown` needs root, and afterwards your own account can no longer read the file; a key file owned by you with mode 0600 is unreadable inside the container). A Docker or Compose secret works too.

Publish the management port (`9090`) only to your scraper's network, never publicly. See [operations](/operators/operations).

## From source

You need Go (the version in `go.mod`), Node.js 22.12 or newer and pnpm (the version pinned in `web/package.json`) to build the application. Building this documentation site needs Node.js 24 or newer.

```sh
git clone https://github.com/aurimasniekis/go-ledger.git
cd go-ledger
make build-full      # builds the web UI, then bin/ledger with it embedded (pure Go, CGO_ENABLED=0)
bin/ledger version
```

`make help` lists the other targets.

## Next

[Getting started](/guide/getting-started) creates the first user, starts the server and walks through the first journey.
