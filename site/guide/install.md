# Install

Ledger is a single binary with the web UI embedded. It needs no other service. Pick one way to get it.

## Release binaries

Each release provides `.tar.gz` archives for linux (amd64 and arm64) and macOS (arm64), with `checksums.txt` (SHA-256) and SBOMs, on the [Releases page](https://github.com/aurimasniekis/go-ledger/releases); the current published release is [v0.1.6](https://github.com/aurimasniekis/go-ledger/releases/tag/v0.1.6). v0.1.7 is being prepared; the commands below show its file names, so use the version you install in place of 0.1.7 until it is published. Download the archive for your platform and `checksums.txt`, verify the checksum, unpack, and put `ledger` on your `PATH`:

```sh
sha256sum --check --ignore-missing checksums.txt
tar -xzf ledger_0.1.7_linux_amd64.tar.gz
ledger version
```

## Container

Multi-architecture images (linux/amd64 and linux/arm64) are published for releases as `docker.io/aurimasniekis/ledger`, tagged with the version (and `latest` for stable releases). The image runs as a non-root user, listens on `:8080` inside the container and keeps its database in `/data`.

Create the administrator before the first start, with the same image version as the server. The server is not running yet, so there is no downtime:

```sh
docker volume create ledger-data
printf 'administrator password: ' >&2; stty -echo; read -r PASSWORD; stty echo; echo >&2   # POSIX sh: nothing is echoed
printf '%s\n' "$PASSWORD" | docker run --rm -i \
  -v ledger-data:/data \
  -e LEDGER_REPORTING_TIMEZONE=Europe/Vilnius \
  -e LEDGER_KEK_FILE=/run/secrets/ledger-kek \
  -v "$PWD/ledger.kek:/run/secrets/ledger-kek:ro" \
  docker.io/aurimasniekis/ledger:0.1.7 \
  auth set-password --create administrator alice
unset PASSWORD
```

Then start the server:

```sh
docker run -d --name ledger \
  -p 127.0.0.1:8080:8080 \
  -v ledger-data:/data \
  -e LEDGER_REPORTING_TIMEZONE=Europe/Vilnius \
  -e LEDGER_KEK_FILE=/run/secrets/ledger-kek \
  -v "$PWD/ledger.kek:/run/secrets/ledger-kek:ro" \
  docker.io/aurimasniekis/ledger:0.1.7
```

The image runs as uid 65532, so that user must be able to read the key file. On rootful Docker, run `chown 65532 ledger.kek && chmod 400 ledger.kek` before starting (the `chown` needs root, and afterwards your own account can no longer read the file; a key file owned by you with mode 0600 is unreadable inside the container).

On rootless Docker a host `chown 65532` fails, because your account cannot give a file to the subordinate host uid that container uid 65532 maps to. Run the same `chown` and `chmod` in a helper container instead, which is root inside the rootless namespace:

```sh
docker run --rm -v "$PWD:/k" busybox sh -c 'chown 65532 /k/ledger.kek && chmod 400 /k/ledger.kek'
```

Checked on rootless Docker with a throwaway key: a 0600 file failed with `permission denied`, and after this helper step `auth set-password` exited 0. Not checked: rootful Docker with the helper, and Podman.

A Compose file secret is a bind mount too, so it keeps the host owner and mode: give it the same owner and mode as above. Only Docker Swarm secrets set an owner and mode of their own (not tested here). Host commands after the first start (a break-glass fix, or a token made on the host) need the server stopped: [operations](/operators/operations#host-commands-and-the-instance-lock) has the stop, run once, start recipes for Docker and Compose.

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

Next: [First run](/guide/getting-started) creates the first user, starts the server and walks through the first journey.
