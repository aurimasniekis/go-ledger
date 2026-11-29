# Licence report

Status: generated on 2026-11-29 by scripts/licences/generate.mjs (OP4). Re-run it after changing go.mod, go.sum or web/pnpm-lock.yaml.

## Summary

- Go: 87 modules in go list -m all. 29 are compiled into bin/ledger (cmd/ledger, CGO_ENABLED=0). 58 are in the module graph only and compiled into no package of this repository.
- Web lockfile: 332 package versions. 97 are production dependencies (bundled into the UI); 235 are development-only (build, lint and test tools, not bundled).
- Compatibility with Apache-2.0 distribution: no dependency compiled into ledger or in the production web set has a licence incompatible with Apache-2.0. All of them are permissive (Apache-2.0, MIT, BSD-2/3-Clause, ISC, Unlicense).
- Notices: go-pulse, go-oidc and yaml.v3 ship NOTICE files. The repository NOTICE file reproduces them. THIRD_PARTY_LICENSES.md reproduces the licence texts that binary distributions must carry.
- Copyleft, no incompatibility: no MPL-2.0 module is compiled into ledger. The MPL-2.0, CC-BY-4.0 and BlueOak-1.0.0 packages in the lockfile are development-only.
- Unclassified: none. Every compiled and graph-only module was classified from its LICENSE file.
- terraform-provider-ledger (report only): 77 modules named in its go.mod (145 in its module graph). 24 of them are MPL-2.0, a file-level copyleft licence. Its own licence is Apache-2.0. See the terraform-provider-ledger section and the open decision below.

## Method

1. Go: go mod download all, then go list -m for each module directory. A module licence is classified from its own LICENSE file by text patterns in generate.mjs.
2. Compiled set: go list -deps ./cmd/ledger. go-licenses v2.0.1 (go run, pinned) reports the licence of each compiled package; its per-module result is in the compiled table.
3. Web: pnpm licenses list --json and --prod against the lockfile (after pnpm install --frozen-lockfile). The licence value is pnpm's; copyright lines come from the package LICENSE file when the package ships one.
4. Outputs: docs/licences.md (this report), NOTICE (the NOTICE texts of compiled modules) and THIRD_PARTY_LICENSES.md (copyright notices and licence texts).

## Go modules compiled into ledger (29)

| Module | Version | Licence (from LICENSE) | go-licenses reports | NOTICE file | Note |
|---|---|---|---|---|---|
| github.com/aurimasniekis/go-pulse | v0.1.7 | Apache-2.0 | Apache-2.0 | NOTICE | - |
| github.com/coreos/go-oidc/v3 | v3.21.0 | Apache-2.0 | Apache-2.0 | NOTICE | - |
| github.com/dustin/go-humanize | v1.1.0 | MIT | MIT | - | - |
| github.com/expr-lang/expr | v1.18.1 | MIT | MIT | - | - |
| github.com/go-jose/go-jose/v4 | v4.1.9 | Apache-2.0 | Apache-2.0, BSD-3-Clause | - | go-licenses reports more than one licence |
| github.com/google/jsonschema-go | v0.4.3 | MIT | MIT | - | - |
| github.com/google/uuid | v1.6.0 | BSD-3-Clause | BSD-3-Clause | - | - |
| github.com/klauspost/compress | v1.20.1 | Apache-2.0 | Apache-2.0, BSD-3-Clause, MIT | - | go-licenses reports more than one licence |
| github.com/modelcontextprotocol/go-sdk | v1.8.0 | Apache-2.0 | Apache-2.0, MIT | - | go-licenses reports more than one licence |
| github.com/nats-io/jwt/v2 | v2.8.2 | Apache-2.0 | Apache-2.0 | - | - |
| github.com/nats-io/nats.go | v1.55.0 | Apache-2.0 | Apache-2.0 | - | - |
| github.com/nats-io/nkeys | v0.4.16 | Apache-2.0 | Apache-2.0 | - | - |
| github.com/nats-io/nuid | v1.0.1 | Apache-2.0 | Apache-2.0 | - | - |
| github.com/oklog/ulid/v2 | v2.1.2 | Apache-2.0 | Apache-2.0 | - | - |
| github.com/remyoudompheng/bigfft | v0.0.0-20230129092748-24d4a6f8daec | BSD-3-Clause | BSD-3-Clause | - | - |
| github.com/segmentio/asm | v1.1.3 | MIT | MIT | - | - |
| github.com/segmentio/encoding | v0.5.4 | MIT | MIT | - | - |
| github.com/yosida95/uritemplate/v3 | v3.0.2 | BSD-3-Clause | BSD-3-Clause | - | - |
| go.yaml.in/yaml/v3 | v3.0.6 | MIT | MIT | NOTICE | - |
| golang.org/x/crypto | v0.58.0 | BSD-3-Clause | BSD-3-Clause | - | - |
| golang.org/x/oauth2 | v0.38.0 | BSD-3-Clause | BSD-3-Clause | - | - |
| golang.org/x/sync | v0.24.0 | BSD-3-Clause | BSD-3-Clause | - | - |
| golang.org/x/sys | v0.49.0 | BSD-3-Clause | BSD-3-Clause | - | - |
| golang.org/x/text | v0.43.0 | BSD-3-Clause | BSD-3-Clause | - | - |
| golang.org/x/time | v0.16.0 | BSD-3-Clause | BSD-3-Clause | - | - |
| modernc.org/libc | v1.80.1 | BSD-3-Clause | BSD-3-Clause | - | more licence files: LICENSE-3RD-PARTY.md |
| modernc.org/mathutil | v1.7.1 | BSD-3-Clause | BSD-3-Clause | - | - |
| modernc.org/memory | v1.12.1 | BSD-3-Clause | BSD-3-Clause | - | more licence files: LICENSE-GO, LICENSE-LOGO, LICENSE-MMAP-GO |
| modernc.org/sqlite | v1.62.0 | BSD-3-Clause | BSD-3-Clause | - | more licence files: LICENSE-3RD-PARTY.md, LICENSE-SQLITE, LICENSE-SQLITE_VEC |

## Go modules in the module graph only (58)

Listed by go list -m all but compiled into no package of cmd/ledger: test, tool or unused dependencies of other modules.

| Module | Version | Licence (from LICENSE) |
|---|---|---|
| cloud.google.com/go/compute/metadata | v0.3.0 | Apache-2.0 |
| filippo.io/age | v1.3.2 | BSD-3-Clause |
| filippo.io/hpke | v0.4.0 | BSD-3-Clause |
| github.com/antithesishq/antithesis-sdk-go | v0.8.0-default-no-op | MIT |
| github.com/beorn7/perks | v1.0.1 | MIT |
| github.com/cenkalti/backoff/v5 | v5.0.3 | MIT |
| github.com/cespare/xxhash/v2 | v2.3.0 | MIT |
| github.com/danielgtaylor/huma/v2 | v2.39.1 | MIT |
| github.com/go-acme/lego/v4 | v4.35.2 | MIT |
| github.com/golang-jwt/jwt/v5 | v5.3.1 | MIT |
| github.com/google/go-cmp | v0.7.0 | BSD-3-Clause |
| github.com/google/go-tpm | v0.9.8 | Apache-2.0 |
| github.com/google/nftables | v0.3.0 | Apache-2.0 |
| github.com/google/pprof | v0.0.0-20261016150608-1facf8f91b50 | Apache-2.0 |
| github.com/hashicorp/golang-lru/v2 | v2.0.7 | MPL-2.0 |
| github.com/inconshreveable/mousetrap | v1.1.0 | Apache-2.0 |
| github.com/klauspost/cpuid/v2 | v2.4.0 | MIT |
| github.com/klauspost/crc32 | v1.3.0 | BSD-3-Clause |
| github.com/mattn/go-isatty | v0.0.24 | MIT |
| github.com/mdlayher/netlink | v1.7.3-0.20250113171957-fbb4dce95f42 | MIT |
| github.com/mdlayher/socket | v0.5.0 | MIT |
| github.com/miekg/dns | v1.1.72 | BSD-3-Clause |
| github.com/minio/crc64nvme | v1.1.1 | Apache-2.0 |
| github.com/minio/highwayhash | v1.0.4 | Apache-2.0 |
| github.com/minio/md5-simd | v1.1.2 | Apache-2.0 |
| github.com/minio/minio-go/v7 | v7.4.1 | Apache-2.0 |
| github.com/munnerz/goautoneg | v0.0.0-20191010083416-a7dc8b61c822 | BSD-3-Clause |
| github.com/nats-io/nats-server/v2 | v2.15.1 | Apache-2.0 |
| github.com/ncruces/go-strftime | v1.1.0 | MIT |
| github.com/pborman/getopt | v0.0.0-20170112200414-7148bc3a4c30 | BSD-3-Clause |
| github.com/philhofer/fwd | v1.2.0 | MIT |
| github.com/prometheus/client_golang | v1.25.0 | Apache-2.0 |
| github.com/prometheus/client_model | v0.6.3 | Apache-2.0 |
| github.com/prometheus/common | v0.72.0 | Apache-2.0 |
| github.com/prometheus/procfs | v0.22.0 | Apache-2.0 |
| github.com/rs/xid | v1.6.0 | MIT |
| github.com/spf13/cobra | v1.10.2 | Apache-2.0 |
| github.com/spf13/pflag | v1.0.10 | BSD-3-Clause |
| github.com/synadia-io/orbit.go/jetstreamext | v0.3.2 | Apache-2.0 |
| github.com/synadia-io/orbit.go/natsext | v0.1.3 | Apache-2.0 |
| github.com/tinylib/msgp | v1.6.4 | MIT |
| github.com/zeebo/xxh3 | v1.1.0 | BSD-2-Clause |
| golang.org/x/mod | v0.42.0 | BSD-3-Clause |
| golang.org/x/net | v0.62.0 | BSD-3-Clause |
| golang.org/x/term | v0.47.0 | BSD-3-Clause |
| golang.org/x/tools | v0.52.0 | BSD-3-Clause |
| google.golang.org/protobuf | v1.36.12 | BSD-3-Clause |
| gopkg.in/ini.v1 | v1.67.3 | Apache-2.0 |
| modernc.org/cc/v4 | v4.30.6-0.20261101114202-1b9d1a076f6b | BSD-3-Clause |
| modernc.org/ccgo/v4 | v4.38.1 | BSD-3-Clause |
| modernc.org/fileutil | v1.4.0 | BSD-3-Clause |
| modernc.org/gc/v2 | v2.6.5 | BSD-3-Clause |
| modernc.org/gc/v3 | v3.2.0 | BSD-3-Clause |
| modernc.org/goabi0 | v0.2.0 | BSD-3-Clause |
| modernc.org/opt | v0.2.0 | BSD-3-Clause |
| modernc.org/sortutil | v1.2.1 | BSD-3-Clause |
| modernc.org/strutil | v1.2.1 | BSD-3-Clause |
| modernc.org/token | v1.1.0 | BSD-3-Clause |

## Web packages bundled in the UI: production (97)

| Package | Version | Licence | Licence file in package |
|---|---|---|---|
| @floating-ui/core | 1.8.0 | MIT | yes |
| @floating-ui/dom | 1.8.0 | MIT | yes |
| @floating-ui/react-dom | 2.1.9 | MIT | yes |
| @floating-ui/utils | 0.2.12 | MIT | yes |
| @radix-ui/number | 1.1.3 | MIT | yes |
| @radix-ui/primitive | 1.2.0 | MIT | yes |
| @radix-ui/react-accessible-icon | 1.2.0 | MIT | yes |
| @radix-ui/react-accordion | 1.3.1 | MIT | yes |
| @radix-ui/react-alert-dialog | 1.2.1 | MIT | yes |
| @radix-ui/react-arrow | 1.1.17 | MIT | yes |
| @radix-ui/react-aspect-ratio | 1.2.0 | MIT | yes |
| @radix-ui/react-avatar | 1.3.1 | MIT | yes |
| @radix-ui/react-checkbox | 1.4.1 | MIT | yes |
| @radix-ui/react-collapsible | 1.2.1 | MIT | yes |
| @radix-ui/react-collection | 1.2.0 | MIT | yes |
| @radix-ui/react-compose-refs | 1.1.5 | MIT | yes |
| @radix-ui/react-context | 1.3.0 | MIT | yes |
| @radix-ui/react-context-menu | 2.4.1 | MIT | yes |
| @radix-ui/react-dialog | 1.3.1 | MIT | yes |
| @radix-ui/react-direction | 1.2.0 | MIT | yes |
| @radix-ui/react-dismissable-layer | 1.2.1 | MIT | yes |
| @radix-ui/react-dropdown-menu | 2.2.1 | MIT | yes |
| @radix-ui/react-focus-guards | 1.2.0 | MIT | yes |
| @radix-ui/react-focus-scope | 1.3.1 | MIT | yes |
| @radix-ui/react-form | 0.3.0 | MIT | yes |
| @radix-ui/react-hover-card | 1.2.1 | MIT | yes |
| @radix-ui/react-id | 1.1.4 | MIT | yes |
| @radix-ui/react-label | 2.1.17 | MIT | yes |
| @radix-ui/react-menu | 2.2.1 | MIT | yes |
| @radix-ui/react-menubar | 1.2.1 | MIT | yes |
| @radix-ui/react-navigation-menu | 1.4.1 | MIT | yes |
| @radix-ui/react-one-time-password-field | 0.2.1 | MIT | yes |
| @radix-ui/react-password-toggle-field | 0.2.1 | MIT | yes |
| @radix-ui/react-popover | 1.3.1 | MIT | yes |
| @radix-ui/react-popper | 1.4.0 | MIT | yes |
| @radix-ui/react-portal | 1.2.0 | MIT | yes |
| @radix-ui/react-presence | 1.1.11 | MIT | yes |
| @radix-ui/react-primitive | 2.2.0 | MIT | yes |
| @radix-ui/react-progress | 1.2.1 | MIT | yes |
| @radix-ui/react-radio-group | 1.5.1 | MIT | yes |
| @radix-ui/react-roving-focus | 1.2.1 | MIT | yes |
| @radix-ui/react-scroll-area | 1.4.0 | MIT | yes |
| @radix-ui/react-select | 2.4.1 | MIT | yes |
| @radix-ui/react-separator | 1.2.0 | MIT | yes |
| @radix-ui/react-slider | 1.6.1 | MIT | yes |
| @radix-ui/react-slot | 1.5.0 | MIT | yes |
| @radix-ui/react-switch | 1.4.1 | MIT | yes |
| @radix-ui/react-tabs | 1.2.1 | MIT | yes |
| @radix-ui/react-toast | 1.3.1 | MIT | yes |
| @radix-ui/react-toggle | 1.2.1 | MIT | yes |
| @radix-ui/react-toggle-group | 1.2.1 | MIT | yes |
| @radix-ui/react-toolbar | 1.2.1 | MIT | yes |
| @radix-ui/react-tooltip | 1.4.1 | MIT | yes |
| @radix-ui/react-use-callback-ref | 1.1.5 | MIT | yes |
| @radix-ui/react-use-controllable-state | 1.3.0 | MIT | yes |
| @radix-ui/react-use-effect-event | 0.0.5 | MIT | yes |
| @radix-ui/react-use-escape-keydown | 1.1.6 | MIT | yes |
| @radix-ui/react-use-is-hydrated | 0.1.3 | MIT | yes |
| @radix-ui/react-use-layout-effect | 1.1.4 | MIT | yes |
| @radix-ui/react-use-previous | 1.1.4 | MIT | yes |
| @radix-ui/react-use-rect | 1.1.4 | MIT | yes |
| @radix-ui/react-use-size | 1.1.5 | MIT | yes |
| @radix-ui/react-visually-hidden | 1.2.13 | MIT | yes |
| @radix-ui/rect | 1.1.3 | MIT | yes |
| @tanstack/devtools-event-client | 0.4.4 | MIT | yes |
| @tanstack/form-core | 1.33.5 | MIT | yes |
| @tanstack/history | 1.162.5 | MIT | yes |
| @tanstack/pacer-lite | 0.1.1 | MIT | yes |
| @tanstack/query-core | 5.108.2 | MIT | yes |
| @tanstack/react-form | 1.33.5 | MIT | yes |
| @tanstack/react-query | 5.108.2 | MIT | yes |
| @tanstack/react-router | 1.170.46 | MIT | yes |
| @tanstack/react-store | 0.11.2 | MIT | yes |
| @tanstack/router-core | 1.171.39 | MIT | yes |
| @tanstack/store | 0.11.2 | MIT | yes |
| aria-hidden | 1.2.6 | MIT | yes |
| class-variance-authority | 0.7.1 | Apache-2.0 | yes |
| clsx | 2.1.1 | MIT | yes |
| cookie-es | 3.1.1 | MIT | yes |
| detect-node-es | 1.1.0 | MIT | yes |
| get-nonce | 1.0.1 | MIT | yes |
| isbot | 5.2.3 | Unlicense | yes |
| lucide-react | 1.77.0 | ISC | yes |
| radix-ui | 1.8.1 | MIT | yes |
| react | 19.3.1 | MIT | yes |
| react-dom | 19.3.1 | MIT | yes |
| react-remove-scroll | 2.7.2 | MIT | yes |
| react-remove-scroll-bar | 2.3.8 | MIT | no |
| react-style-singleton | 2.2.3 | MIT | yes |
| scheduler | 0.28.0 | MIT | yes |
| seroval | 1.8.2 | MIT | yes |
| seroval-plugins | 1.8.0 | MIT | yes |
| tailwind-merge | 3.7.1 | MIT | yes |
| tslib | 2.9.1 | 0BSD | yes |
| use-callback-ref | 1.3.3 | MIT | yes |
| use-sidecar | 1.1.3 | MIT | yes |
| use-sync-external-store | 1.7.0 | MIT | yes |

## Web packages: development only (235)

Build, lint, test and type-check tooling and its transitive packages. Not bundled into the UI.

| Package | Version | Licence | Licence file in package |
|---|---|---|---|
| @adobe/css-tools | 4.5.0 | MIT | yes |
| @babel/code-frame | 7.29.7 | MIT | yes |
| @babel/compat-data | 7.29.7 | MIT | yes |
| @babel/core | 7.29.13 | MIT | yes |
| @babel/generator | 7.29.14 | MIT | yes |
| @babel/helper-compilation-targets | 7.29.13 | MIT | yes |
| @babel/helper-globals | 7.29.7 | MIT | yes |
| @babel/helper-module-imports | 7.29.7 | MIT | yes |
| @babel/helper-module-transforms | 7.29.14 | MIT | yes |
| @babel/helper-string-parser | 7.29.14 | MIT | yes |
| @babel/helper-validator-identifier | 7.29.7 | MIT | yes |
| @babel/helper-validator-option | 7.29.7 | MIT | yes |
| @babel/helpers | 7.29.14 | MIT | yes |
| @babel/parser | 7.29.14 | MIT | yes |
| @babel/runtime | 7.29.14 | MIT | yes |
| @babel/template | 7.29.7 | MIT | yes |
| @babel/traverse | 7.29.14 | MIT | yes |
| @babel/types | 7.29.14 | MIT | yes |
| @cacheable/memory | 2.2.0 | MIT | yes |
| @cacheable/utils | 2.5.0 | MIT | yes |
| @eslint-community/eslint-utils | 4.10.1 | MIT | yes |
| @eslint-community/regexpp | 4.12.3 | MIT | yes |
| @eslint/config-array | 0.23.6 | Apache-2.0 | yes |
| @eslint/config-helpers | 0.7.0 | Apache-2.0 | yes |
| @eslint/core | 1.2.1 | Apache-2.0 | yes |
| @eslint/js | 10.0.1 | MIT | yes |
| @eslint/object-schema | 3.0.5 | Apache-2.0 | yes |
| @eslint/plugin-kit | 0.7.3 | Apache-2.0 | yes |
| @exodus/bytes | 1.16.0 | MIT | yes |
| @humanfs/core | 0.19.2 | Apache-2.0 | yes |
| @humanfs/node | 0.16.8 | Apache-2.0 | yes |
| @humanfs/types | 0.15.0 | Apache-2.0 | no |
| @humanwhocodes/module-importer | 1.0.1 | Apache-2.0 | yes |
| @humanwhocodes/retry | 0.4.3 | Apache-2.0 | yes |
| @isaacs/nonrecursive-glob-match | 1.1.0 | BlueOak-1.0.0 | yes |
| @jridgewell/gen-mapping | 0.3.13 | MIT | yes |
| @jridgewell/remapping | 2.3.5 | MIT | yes |
| @jridgewell/resolve-uri | 3.1.3 | MIT | yes |
| @jridgewell/sourcemap-codec | 1.6.0 | MIT | yes |
| @jridgewell/trace-mapping | 0.3.31 | MIT | yes |
| @keyv/bigmap | 1.3.1 | MIT | yes |
| @keyv/serialize | 1.1.1 | MIT | yes |
| @oxc-project/types | 0.156.0 | MIT | yes |
| @playwright/test | 1.65.1 | Apache-2.0 | yes |
| @rolldown/binding-linux-x64-gnu | 1.2.19 | MIT | no |
| @rolldown/pluginutils | 1.1.1 | MIT | yes |
| @tailwindcss/node | 4.3.5 | MIT | yes |
| @tailwindcss/oxide | 4.3.5 | MIT | yes |
| @tailwindcss/oxide-linux-x64-gnu | 4.3.5 | MIT | yes |
| @tailwindcss/oxide-wasm32-wasi | 4.3.5 | MIT | no |
| @tailwindcss/vite | 4.3.5 | MIT | yes |
| @testing-library/dom | 10.4.2 | MIT | yes |
| @testing-library/jest-dom | 8.0.0 | MIT | yes |
| @testing-library/react | 16.3.3 | MIT | yes |
| @testing-library/user-event | 14.6.13 | MIT | yes |
| @types/aria-query | 5.0.4 | MIT | yes |
| @types/chai | 5.2.3 | MIT | yes |
| @types/deep-eql | 4.0.2 | MIT | yes |
| @types/esrecurse | 4.3.1 | MIT | yes |
| @types/estree | 1.0.10 | MIT | yes |
| @types/json-schema | 7.0.15 | MIT | yes |
| @types/node | 24.19.2 | MIT | yes |
| @types/react | 19.3.0 | MIT | yes |
| @types/react-dom | 19.3.0 | MIT | yes |
| @typescript-eslint/eslint-plugin | 8.73.0 | MIT | yes |
| @typescript-eslint/parser | 8.73.0 | MIT | yes |
| @typescript-eslint/project-service | 8.73.0 | MIT | yes |
| @typescript-eslint/scope-manager | 8.73.0 | MIT | yes |
| @typescript-eslint/tsconfig-utils | 8.73.0 | MIT | yes |
| @typescript-eslint/type-utils | 8.73.0 | MIT | yes |
| @typescript-eslint/types | 8.73.0 | MIT | yes |
| @typescript-eslint/typescript-estree | 8.73.0 | MIT | yes |
| @typescript-eslint/utils | 8.73.0 | MIT | yes |
| @typescript-eslint/visitor-keys | 8.73.0 | MIT | yes |
| @vitejs/plugin-react | 6.3.0 | MIT | yes |
| @vitest/mocker | 5.1.1 | MIT | yes |
| @vitest/spy | 5.1.1 | MIT | yes |
| acorn | 8.19.0 | MIT | yes |
| acorn-jsx | 5.3.2 | MIT | yes |
| ajv | 6.15.0 | MIT | yes |
| ansi-regex | 5.0.1 | MIT | yes |
| ansi-styles | 5.2.0 | MIT | yes |
| aria-query | 5.3.0 | Apache-2.0 | yes |
| aria-query | 5.3.2 | Apache-2.0 | yes |
| assertion-error | 2.0.1 | MIT | yes |
| balanced-match | 4.0.4 | MIT | yes |
| baseline-browser-mapping | 2.11.38 | Apache-2.0 | yes |
| bcp-47 | 2.1.2 | MIT | yes |
| bcp-47-match | 2.0.3 | MIT | yes |
| brace-expansion | 5.0.13 | MIT | yes |
| browserslist | 4.29.6 | MIT | yes |
| cacheable | 2.5.0 | MIT | yes |
| caniuse-lite | 1.0.30001826 | CC-BY-4.0 | yes |
| chai | 6.3.0 | MIT | yes |
| convert-source-map | 2.0.0 | MIT | yes |
| cross-spawn | 7.0.6 | MIT | yes |
| css.escape | 1.5.1 | MIT | yes |
| csstype | 3.2.4 | MIT | yes |
| data-urls | 8.0.0 | MIT | yes |
| debug | 4.4.3 | MIT | yes |
| decimal.js | 10.6.0 | MIT | yes |
| deep-is | 0.1.4 | MIT | yes |
| dequal | 2.0.3 | MIT | yes |
| detect-libc | 2.1.2 | Apache-2.0 | yes |
| dom-accessibility-api | 0.5.16 | MIT | yes |
| dom-accessibility-api | 0.6.3 | MIT | yes |
| electron-to-chromium | 1.5.491 | ISC | yes |
| enhanced-resolve | 5.27.0 | MIT | yes |
| entities | 9.0.0 | BSD-2-Clause | yes |
| es-module-lexer | 2.3.2 | MIT | yes |
| escalade | 3.2.0 | MIT | yes |
| escape-string-regexp | 4.0.0 | MIT | yes |
| eslint | 10.15.0 | MIT | yes |
| eslint-plugin-react-hooks | 7.1.1 | MIT | yes |
| eslint-scope | 9.1.2 | BSD-2-Clause | yes |
| eslint-visitor-keys | 3.4.3 | Apache-2.0 | yes |
| eslint-visitor-keys | 5.0.1 | Apache-2.0 | yes |
| espree | 11.2.0 | BSD-2-Clause | yes |
| esquery | 1.7.0 | BSD-3-Clause | yes |
| esrecurse | 4.3.0 | BSD-2-Clause | no |
| estraverse | 5.3.0 | BSD-2-Clause | yes |
| estree-walker | 3.0.3 | MIT | yes |
| esutils | 2.0.3 | BSD-2-Clause | yes |
| expect-type | 1.4.0 | Apache-2.0 | yes |
| fast-deep-equal | 3.1.3 | MIT | yes |
| fast-json-stable-stringify | 2.1.0 | MIT | yes |
| fast-levenshtein | 2.0.6 | MIT | yes |
| fdir | 6.5.0 | MIT | yes |
| file-entry-cache | 11.1.5 | MIT | yes |
| find-up | 5.0.0 | MIT | yes |
| flat-cache | 6.1.23 | MIT | yes |
| flatted | 3.4.4 | ISC | yes |
| gensync | 1.0.0-beta.2 | MIT | yes |
| glob-parent | 6.0.2 | ISC | yes |
| globals | 17.14.0 | MIT | yes |
| graceful-fs | 4.2.12 | BlueOak-1.0.0 | yes |
| hashery | 1.5.1 | MIT | yes |
| hermes-estree | 0.25.1 | MIT | yes |
| hermes-parser | 0.25.1 | MIT | yes |
| hookified | 1.15.1 | MIT | yes |
| hookified | 2.2.0 | MIT | yes |
| html-encoding-sniffer | 7.0.0 | MIT | yes |
| ignore | 5.3.2 | MIT | yes |
| ignore | 7.0.16 | MIT | yes |
| imurmurhash | 0.1.4 | MIT | no |
| indent-string | 4.0.0 | MIT | yes |
| is-alphabetical | 2.0.1 | MIT | yes |
| is-alphanumerical | 2.0.1 | MIT | yes |
| is-decimal | 2.0.1 | MIT | yes |
| is-extglob | 2.1.1 | MIT | yes |
| is-glob | 4.0.3 | MIT | yes |
| is-potential-custom-element-name | 1.0.1 | MIT | yes |
| isexe | 2.0.0 | ISC | yes |
| jiti | 2.7.0 | MIT | yes |
| js-tokens | 4.0.0 | MIT | yes |
| jsdom | 31.0.1 | MIT | yes |
| jsesc | 3.1.0 | MIT | yes |
| json-schema-traverse | 0.4.1 | MIT | yes |
| json-stable-stringify-without-jsonify | 1.0.1 | MIT | yes |
| json5 | 2.2.3 | MIT | yes |
| keyv | 5.6.0 | MIT | yes |
| levn | 0.4.1 | MIT | yes |
| lightningcss | 1.33.0 | MPL-2.0 | yes |
| lightningcss-linux-x64-gnu | 1.33.0 | MPL-2.0 | yes |
| locate-path | 6.0.0 | MIT | yes |
| lru-cache | 11.5.3 | BlueOak-1.0.0 | yes |
| lru-cache | 5.1.1 | ISC | yes |
| lz-string | 1.5.0 | MIT | yes |
| magic-string | 1.4.5 | MIT | yes |
| min-indent | 1.0.1 | MIT | yes |
| minimatch | 11.0.9 | BlueOak-1.0.0 | yes |
| ms | 2.1.3 | MIT | yes |
| nanoid | 3.3.20 | MIT | yes |
| natural-compare | 1.4.0 | MIT | no |
| node-releases | 2.0.65 | MIT | yes |
| obug | 3.0.0 | MIT | yes |
| optionator | 0.9.4 | MIT | yes |
| p-limit | 3.1.0 | MIT | yes |
| p-locate | 5.0.0 | MIT | yes |
| parse5 | 8.1.1 | MIT | yes |
| parse5-parser-stream | 8.1.1 | MIT | yes |
| path-exists | 4.0.0 | MIT | yes |
| path-key | 3.1.1 | MIT | yes |
| picocolors | 1.1.1 | ISC | yes |
| picomatch | 4.0.7 | MIT | yes |
| playwright | 1.65.1 | Apache-2.0 | yes |
| playwright-core | 1.65.1 | Apache-2.0 | yes |
| postcss | 8.5.33 | MIT | yes |
| prelude-ls | 1.2.1 | MIT | yes |
| pretty-format | 27.5.1 | MIT | yes |
| punycode | 2.3.1 | MIT | yes |
| qified | 0.10.1 | MIT | yes |
| react-is | 17.0.2 | MIT | yes |
| redent | 3.0.0 | MIT | yes |
| rolldown | 1.2.19 | MIT | yes |
| saxes | 6.0.0 | ISC | no |
| semver | 6.3.2 | ISC | yes |
| semver | 7.8.6 | ISC | yes |
| shebang-command | 2.0.0 | MIT | yes |
| shebang-regex | 3.0.0 | MIT | yes |
| source-map-js | 1.2.4 | BSD-3-Clause | yes |
| std-env | 4.3.0 | MIT | yes |
| strip-indent | 3.0.0 | MIT | yes |
| tailwindcss | 4.3.5 | MIT | yes |
| tapable | 2.3.4 | MIT | yes |
| tinybench | 6.2.4 | MIT | yes |
| tinyexec | 1.3.1 | MIT | yes |
| tinyglobby | 0.2.17 | MIT | yes |
| tldts | 7.5.5 | MIT | yes |
| tldts-core | 7.5.5 | MIT | yes |
| tough-cookie | 6.1.0 | BSD-3-Clause | yes |
| tr46 | 7.0.0 | MIT | yes |
| ts-api-utils | 2.5.0 | MIT | yes |
| type-check | 0.4.0 | MIT | yes |
| typescript | 6.0.3 | Apache-2.0 | yes |
| typescript-eslint | 8.73.0 | MIT | yes |
| undici | 8.12.4 | MIT | yes |
| undici-types | 7.24.6 | MIT | yes |
| update-browserslist-db | 1.4.0 | MIT | yes |
| uri-js | 4.4.1 | BSD-2-Clause | yes |
| vite | 8.3.8 | MIT | yes |
| vitest | 5.1.1 | MIT | yes |
| w3c-xmlserializer | 6.0.0 | MIT | yes |
| webidl-conversions | 8.0.1 | BSD-2-Clause | yes |
| whatwg-mimetype | 5.0.0 | MIT | yes |
| whatwg-url | 17.3.0 | MIT | yes |
| which | 2.0.2 | ISC | yes |
| why-is-node-running | 3.2.1 | MIT | yes |
| word-wrap | 1.2.5 | MIT | yes |
| xml-name-validator | 5.0.0 | Apache-2.0 | yes |
| xmlchars | 2.2.0 | MIT | yes |
| yallist | 3.1.1 | ISC | yes |
| yocto-queue | 0.1.0 | MIT | yes |
| zod | 4.6.7 | MIT | yes |
| zod-validation-error | 4.0.2 | MIT | yes |

## terraform-provider-ledger (report only)

Source: terraform-provider-ledger origin/work@5bf4f8b (go.mod, LICENSE). Only its go.mod and LICENSE were read; nothing in that repository was changed. Its own licence: Apache-2.0.

The table lists the modules named in its go.mod, with the licence read from each module. The provider also compiles 68 transitive modules that go.mod does not name; they are not listed here.

| Module | Version | Licence (from LICENSE) |
|---|---|---|
| github.com/BurntSushi/toml | v1.2.1 | MIT |
| github.com/Kunde21/markdownfmt/v3 | v3.1.0 | MIT |
| github.com/Masterminds/goutils | v1.1.1 | Apache-2.0 |
| github.com/Masterminds/semver/v3 | v3.2.0 | MIT |
| github.com/Masterminds/sprig/v3 | v3.2.3 | MIT |
| github.com/ProtonMail/go-crypto | v1.4.1 | BSD-3-Clause |
| github.com/agext/levenshtein | v1.2.3 | Apache-2.0 |
| github.com/apparentlymart/go-textseg/v15 | v15.0.0 | MIT |
| github.com/armon/go-radix | v1.0.0 | MIT |
| github.com/bgentry/speakeasy | v0.1.0 | MIT |
| github.com/bmatcuk/doublestar/v4 | v4.10.0 | MIT |
| github.com/cloudflare/circl | v1.6.3 | BSD-3-Clause |
| github.com/fatih/color | v1.18.0 | MIT |
| github.com/golang/protobuf | v1.5.4 | BSD-3-Clause |
| github.com/google/go-cmp | v0.7.0 | BSD-3-Clause |
| github.com/google/uuid | v1.6.0 | BSD-3-Clause |
| github.com/hashicorp/cli | v1.1.7 | MPL-2.0 |
| github.com/hashicorp/errwrap | v1.1.0 | MPL-2.0 |
| github.com/hashicorp/go-checkpoint | v0.5.0 | MPL-2.0 |
| github.com/hashicorp/go-cleanhttp | v0.5.2 | MPL-2.0 |
| github.com/hashicorp/go-cty | v1.5.0 | MIT |
| github.com/hashicorp/go-hclog | v1.6.3 | MIT |
| github.com/hashicorp/go-multierror | v1.1.1 | MPL-2.0 |
| github.com/hashicorp/go-plugin | v1.7.0 | MPL-2.0 |
| github.com/hashicorp/go-retryablehttp | v0.7.8 | MPL-2.0 |
| github.com/hashicorp/go-uuid | v1.0.3 | MPL-2.0 |
| github.com/hashicorp/go-version | v1.9.0 | MPL-2.0 |
| github.com/hashicorp/hc-install | v0.9.4 | MPL-2.0 |
| github.com/hashicorp/hcl/v2 | v2.24.0 | MPL-2.0 |
| github.com/hashicorp/logutils | v1.0.0 | MPL-2.0 |
| github.com/hashicorp/terraform-exec | v0.25.1 | MPL-2.0 |
| github.com/hashicorp/terraform-json | v0.27.3-0.20260213134036-298b8f6b673a | MPL-2.0 |
| github.com/hashicorp/terraform-plugin-docs | v0.25.0 | MPL-2.0 |
| github.com/hashicorp/terraform-plugin-framework | v1.19.0 | MPL-2.0 |
| github.com/hashicorp/terraform-plugin-framework-validators | v0.19.0 | MPL-2.0 |
| github.com/hashicorp/terraform-plugin-go | v0.31.0 | MPL-2.0 |
| github.com/hashicorp/terraform-plugin-log | v0.11.0 | MPL-2.0 |
| github.com/hashicorp/terraform-plugin-sdk/v2 | v2.40.0 | MPL-2.0 |
| github.com/hashicorp/terraform-plugin-testing | v1.16.0 | MPL-2.0 |
| github.com/hashicorp/terraform-registry-address | v0.4.0 | MPL-2.0 |
| github.com/hashicorp/terraform-svchost | v0.2.1 | MPL-2.0 |
| github.com/hashicorp/yamux | v0.1.2 | MPL-2.0 |
| github.com/huandu/xstrings | v1.3.3 | MIT |
| github.com/imdario/mergo | v0.3.15 | BSD-3-Clause |
| github.com/mattn/go-colorable | v0.1.14 | MIT |
| github.com/mattn/go-isatty | v0.0.20 | MIT |
| github.com/mattn/go-runewidth | v0.0.9 | MIT |
| github.com/mitchellh/copystructure | v1.2.0 | MIT |
| github.com/mitchellh/go-testing-interface | v1.14.1 | MIT |
| github.com/mitchellh/go-wordwrap | v1.0.1 | MIT |
| github.com/mitchellh/mapstructure | v1.5.0 | MIT |
| github.com/mitchellh/reflectwalk | v1.0.2 | MIT |
| github.com/oklog/run | v1.2.0 | Apache-2.0 |
| github.com/posener/complete | v1.2.3 | MIT |
| github.com/shopspring/decimal | v1.3.1 | MIT |
| github.com/spf13/cast | v1.5.0 | MIT |
| github.com/vmihailenco/msgpack | v4.0.4+incompatible | BSD-2-Clause |
| github.com/vmihailenco/msgpack/v5 | v5.4.1 | BSD-2-Clause |
| github.com/vmihailenco/tagparser/v2 | v2.0.0 | BSD-2-Clause |
| github.com/yuin/goldmark | v1.7.7 | MIT |
| github.com/yuin/goldmark-meta | v1.1.0 | MIT |
| github.com/zclconf/go-cty | v1.18.1 | MIT |
| go.abhg.dev/goldmark/frontmatter | v0.2.0 | BSD-3-Clause |
| golang.org/x/crypto | v0.57.0 | BSD-3-Clause |
| golang.org/x/exp | v0.0.0-20230626212559-97b1e661b5df | BSD-3-Clause |
| golang.org/x/mod | v0.41.0 | BSD-3-Clause |
| golang.org/x/net | v0.60.0 | BSD-3-Clause |
| golang.org/x/sync | v0.23.0 | BSD-3-Clause |
| golang.org/x/sys | v0.48.0 | BSD-3-Clause |
| golang.org/x/text | v0.42.0 | BSD-3-Clause |
| golang.org/x/tools | v0.49.0 | BSD-3-Clause |
| google.golang.org/appengine | v1.6.8 | Apache-2.0 |
| google.golang.org/genproto/googleapis/rpc | v0.0.0-20260526163538-3dc84a4a5aaa | Apache-2.0 |
| google.golang.org/grpc | v1.83.2 | Apache-2.0 |
| google.golang.org/protobuf | v1.36.11 | BSD-3-Clause |
| gopkg.in/yaml.v2 | v2.3.0 | Apache-2.0 |
| gopkg.in/yaml.v3 | v3.0.1 | MIT |

## Obligations and open items

- NOTICE: at the repository root. It carries the NOTICE texts of go-pulse, go-oidc and yaml.v3.
- THIRD_PARTY_LICENSES.md: at the repository root and listed in the release archives in .goreleaser.yaml.
- Docker image: the Dockerfile copies only the binary. ADR-0003 requires the third-party texts with images too. Not changed here; it stays open for the release owner.
- The web bundle was not built or inspected for this report. The production set comes from lockfile resolution.
- Classification is by LICENSE text patterns, cross-checked with go-licenses for the compiled set. No SPDX scanner was run.
- Multi-licence modules: github.com/klauspost/compress is reported by go-licenses as MIT, Apache-2.0 and BSD-3-Clause for different files. modernc.org/sqlite and modernc.org/libc ship LICENSE-3RD-PARTY.md, reproduced in THIRD_PARTY_LICENSES.md.
- Decision for product and staff: the terraform provider depends on MPL-2.0 modules. MPL-2.0 allows distribution under Apache-2.0 when MPL-covered files stay unmodified and their source remains available. This report does not decide that.

