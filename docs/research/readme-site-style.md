# README and documentation site: house-style spec

Status: proposal for implementation. Product-design scope: this file says what to build. It changes no code, page or README.
Date: 2026-11-30. Base: the `work` branch at 26920db.

Operator feedback (2026-11-30): the README is hard to read and the documentation site is weak. Match the house style
of two of the owner's public projects:

- README: [go-hallpass](https://github.com/aurimasniekis/go-hallpass) (and [go-spaceman](https://github.com/aurimasniekis/go-spaceman), which follows the same pattern).
- Sites: <https://aurimasniekis.github.io/go-hallpass/> and <https://aurimasniekis.github.io/go-spaceman/>.

The side-by-side screenshots are in [readme-site-style/](readme-site-style/). Section 1 lists them.

## 0. Decisions in one table

| # | Decision | Why |
|---|---|---|
| D1 | **Keep VitePress 1.6.4.** Both references use VitePress 1.6.4 with the default theme, a `custom.css`, a `Shot` component and, in HallPass, a `Flow` diagram component. Ledger's site already has the same skeleton. | Same generator as the references, so no migration is needed. The gap is content, layout and assets, not tooling. |
| D2 | Keep Ledger's Night Owl tokens (teal or mint primary, violet accent), but use the references' **Inter** font (VitePress's bundled default) instead of the system font stack. | The colours already match SpaceMan's Night Owl family and the app (ADR-0014). The system font override is the most visible type difference from the references. VitePress serves Inter from its own bundle, so there is no external font request. Amend ADR-0086 point 3. |
| D3 | Keep **follow-the-OS appearance** (the VitePress default). | Control decision C-SITE-appearance. SpaceMan forces dark mode; Ledger deliberately doesn't. |
| D4 | **New logo mark** (Section 7): a navy rounded square with three ledger rows: a mint check, a blue dot and an amber triangle. It is used as the hero image, the nav logo, the favicon and the README header. | Both references lead with a logo (README header and site hero). Ledger's current mark is a bare "L", and the hero has no image, so the hero text wraps to five lines across the full width. |
| D5 | The README follows HallPass's order and length: centred header, screenshot, Why, How it works, Screenshots, Quick start, Automation, Documentation, Status and limitations, Security, Contributing, Licence. Target **1,100–1,400 words**; it is 2,334 now and HallPass's is 1,262. | It is the operator's named reference. Detail moves to the site, which already has the pages. |
| D6 | The landing page follows HallPass's layout: a short hero with the logo, **8 feature cards**, the **safety statement**, **How it works** (an SVG diagram), **See it** (a large shot plus a gallery) and **Where to go next**. | The current home has 4 cards, 1 screenshot, no diagram, and a hero line too long for the hero. |
| D7 | **No URL changes.** Only titles, groups and order change, plus new pages. | The site is public. VitePress on Pages has no redirects. |
| D8 | The safety wording stays **verbatim** in the README, the home page, the outlook guide and the footer (Section 8). | Space goal: never present the outlook as money that is safe to spend. |

Only D2 (font) and D4 (logo) are taste calls. Both are cheap to reverse. Neither needs an operator decision before
implementation. If the operator objects in the PR, revert just that item.

## 1. What the references do, and where Ledger differs

Measured on 2026-11-30: the live reference sites, the Ledger site built from `work` (`make docs-build`, then
`vitepress preview`), the READMEs as GitHub renders them, and the source of both reference repositories (`site/.vitepress/`).

| Aspect | HallPass | SpaceMan | Ledger now |
|---|---|---|---|
| Generator and theme | VitePress 1.6.4, default theme + `custom.css`, `Shot.vue`, `Flow.vue` | VitePress 1.6.4 + mermaid plugin, `custom.css`, `Shot.vue`, accessible search button | VitePress 1.6.4, `custom.css`, `Shot.vue` |
| Palette | Blue brand (#2251b5 / #7aa2f7), default greys | Night Owl / Light Owl (navy #011627, blue #82aaff, violet #c792ea) | Night Owl (navy #011627, mint #7fdbca, violet #c792ea), the app's tokens |
| Font | Inter (VitePress default) | Inter | System UI stack (override) |
| Code theme | github-light / github-dark | github-light / night-owl, with comment-contrast fixes | github-light / night-owl, **no contrast fix** |
| Hero | Name with a gradient, a 6-word line, a 3-sentence tagline, the logo on the right, 3 buttons | Same, with a blurred two-colour glow behind the logo | Gradient name, a **13-word line that wraps to 5 lines**, **no image**, 3 buttons (one leaves the site) |
| Feature cards | 8 (2 rows of 4), titles stated as claims | 8 | 4 |
| Body of the home page | How it works (SVG diagram + 4 steps), See it (1 large shot + gallery of 8 + 3 terminal shots), Where to go next | A look at the UI (gallery of 4), status paragraph | Safety callout, 1 shot with a 50-word caption, 3 bullets; an inline `style=` width of 960 px |
| Nav | Get started · Operators · Agents · Security · Reference | Guide · Operators · Reference · Security · Development | Guide · Operators · Reference · Security · Development |
| First sidebar group | Get started: What is HallPass?, Concepts, Try it locally, Install ×2, First run, First agent | Guide: What is SpaceMan?, Concepts, … | Start here: "What Ledger is" (**links to the home page**), Known limitations, Install, Getting started, Configuration, Connect Enable Banking |
| Shots | PNG, 8 px radius, 1 px border, soft shadow, short centred captions | Same | WebP, 6 px radius, border, no shadow, long left-aligned captions |
| README header | Centred 72 px logo, H1, bold one-liner + one sentence, a row of 4 links, a `<picture>` with dark and light screenshots | Same + a status blockquote | `# go-ledger` and two paragraphs. **No image at all** |
| README sections | 9 H2, 1,262 words, 15 images, 1 table (the screenshot grid) | 8 H2, 531 words | 13 H2, 2,334 words, 0 images, 2 tables (features, docs) |

Comparison images (from Playwright at 1440×900, the references first):

- [home-hero-dark.webp](readme-site-style/home-hero-dark.webp), [home-hero-light.webp](readme-site-style/home-hero-light.webp): the first screen of each home page.
- [home-full-dark.webp](readme-site-style/home-full-dark.webp): each home page in full.
- [guide-page-dark.webp](readme-site-style/guide-page-dark.webp): a typical guide page.
- [readme.webp](readme-site-style/readme.webp): the HallPass README beside Ledger's.

What already matches and stays: the sections, base path, `cleanUrls`, local search, edit links, the doc-include link
rewriting, the screenshot pipeline and inventory check, and the Pages workflow.

## 2. README

Rewrite `README.md` with **exactly** these sections in this order. Text in quotes is the copy to use; light edits for
accuracy are fine, but don't add sections. Relative image paths are used, as in HallPass. GitHub renders WebP.

### 2.1 Header (HTML, centred)

```html
<p align="center">
  <img src="site/public/logo.svg" alt="" width="72" height="72">
</p>

<h1 align="center">Ledger</h1>

<p align="center">
  <strong>Your recurring commitments, month by month.</strong><br>
  A self-hosted personal finance app that imports your bank accounts and shows which bills are paid, upcoming or overdue.
</p>

<p align="center">
  <a href="https://aurimasniekis.github.io/go-ledger/">Documentation</a> ·
  <a href="https://aurimasniekis.github.io/go-ledger/guide/install">Install</a> ·
  <a href="https://aurimasniekis.github.io/go-ledger/guide/getting-started">First run</a> ·
  <a href="https://aurimasniekis.github.io/go-ledger/development/limitations">Known limitations</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="site/public/screenshots/month-dark.webp">
  <img src="site/public/screenshots/month-light.webp" alt="Ledger's monthly view: one occurrence paid by hand, two upcoming, and an overdue hosting payment carried in from last month, with totals per currency">
</picture>
```

No badges. Neither reference has any.

### 2.2 Safety statement (directly under the picture)

Use a GitHub alert so it renders as a callout. The wording is the current README's, verbatim:

```markdown
> [!IMPORTANT]
> Ledger shows an **outlook against recorded commitments**: it compares bank balances with the commitments that are
> still due and that Ledger knows about. It is **never** a guarantee of money that is safe to spend. Balances can be
> stale. Transactions can be pending or missing. A commitment that was never recorded is not counted. Amounts are
> combined only across one currency, or through an explicit conversion policy. Every figure carries its currency and
> the time it was last refreshed.
```

### 2.3 `## Why` (2 short paragraphs, about 90 words)

Paragraph 1, the problem: recurring bills (hosting, domains, subscriptions, loan repayments) are spread across banks and
months. A bank app shows transactions but not which bill a payment settled, or what is still due.
Paragraph 2, what Ledger does: you record each commitment once. Ledger imports accounts, balances and transactions
through a bank-data provider (Enable Banking first). It confirms a match on its own only when the match is
unambiguous, and shows the month as paid, upcoming and overdue. Bank facts and your corrections are kept apart, so
nothing the bank sent is overwritten.

### 2.4 `## How it works`

1. A mermaid diagram, which GitHub renders:

````markdown
```mermaid
flowchart LR
    B["Your bank<br/>(via Enable Banking)"] -- "accounts, balances,<br/>transactions (read-only)" --> L["Ledger<br/>bank facts · commitments · matches"]
    Y["You<br/>web UI · CLI · API"] -- "record, correct, undo" --> L
    L --> M["Monthly view<br/>paid · upcoming · overdue"]
    L --> O["Outlook<br/>still due vs balances, per currency"]
```
````

2. Four numbered steps: connect a bank (you authorise at your bank; Ledger never sees your bank credentials). Record
   commitments with an amount, a currency and a schedule. Ledger imports and matches: it confirms only exact,
   unambiguous matches, and everything else waits for review. Read the month and the outlook, and correct anything,
   reversibly.
3. **Key features**: a bold-lead bullet list of exactly these 10 items, one or two lines each, with facts taken from the
   current Features table:
   **Bank data as received** (provider ids, source amounts, idempotent import) · **Recurring commitments** (services,
   servers, domains, subscriptions, debt repayments; deferral plans) · **Monthly view and outlook** (currency and
   freshness on every figure) · **Careful matching** (auto-confirm safeguards, suggestions, review queue, corrections,
   unconfirm) · **Visible freshness** (stale, disconnected, failed; works from local data during outages) · **Exact
   money** (decimal amounts, one currency at a time, conversions with rate and date from locally cached rates) ·
   **Optional model assist** (off by default, only suggests matches) · **Sign-in** (password, TOTP, optional OIDC) ·
   **Built for automation** (Management API with OpenAPI, CLI client, Terraform provider, MCP server, optional Pulse
   events) · **One Go binary** (SQLite, web UI embedded, metrics, health, backup and restore).
4. One closing sentence, in the style of HallPass's "is not a sandbox": "Ledger is **not a spending forecast**: it knows
   only what you recorded and what the bank last sent. See the [known limitations](site link)."

### 2.5 `## Screenshots`

A two-column table of light images, each with a bold caption of at most 6 words under it, as in HallPass. Six cells:

| Image | Caption |
|---|---|
| `outlook-light.webp` | **Outlook against recorded commitments** |
| `matches-light.webp` | **Payment matches waiting for review** |
| `commitments-light.webp` | **Recurring commitments** |
| `month-past-light.webp` | **Last month: paid, overdue, deferred** |
| `accounts-light.webp` | **Imported accounts with freshness** |
| `transactions-light.webp` | **Bank transactions** |

Then one line: "Screenshots are the real UI from the offline test harness, with invented data and a simulated bank."

### 2.6 `## Quick start`

One line with links to the full guides (Install, First run, Connect a bank). Then two subsections, each with **one**
code block of at most 10 lines:

- `### Docker`: the `docker run` command from `site/guide/install.md` with `0.1.0` in place of `<version>`, then one
  sentence on the key file's uid 65532 and a link to Install.
- `### Binary`: download `ledger_0.1.0_linux_amd64.tar.gz` and `checksums.txt` from the v0.1.0 release, then
  `sha256sum --check --ignore-missing checksums.txt`, unpack, create the key (`umask 077; openssl rand -base64 32 > ledger.kek`),
  set `LEDGER_KEK_FILE` and `LEDGER_REPORTING_TIMEZONE`, run `ledger auth set-password --create administrator alice` and
  `ledger serve`. All of these come from `site/guide/getting-started.md`.
- One sentence for building from source: `make build-full` (Go from `go.mod`, Node.js and pnpm), with a link to CONTRIBUTING.
- One sentence: the server listens on `127.0.0.1:8080`. Put a TLS reverse proxy in front before exposing it.

**Don't** add `gh attestation verify` lines like HallPass's: Ledger's release workflow publishes no attestations.

### 2.7 `## Automation` (Ledger's counterpart to HallPass's "For agents")

One code block of 5 to 7 commented lines, showing the binary as an API client: set `LEDGER_URL` and the token variable
(use the name `ledger help` documents), then `ledger commitments list`, `ledger occurrences list --month 2026-12` and
`ledger bank list`. Then three short bullets: the Management API at `/api/v1`, with OpenAPI served at
`/api/v1/openapi.json`. The Terraform provider, linking its repository. The MCP server (`POST /api/v1/mcp` or
`ledger mcp stdio`), with the Management API's permissions and no more.

### 2.8 `## Documentation`

"Everything is on the **[documentation website](https://aurimasniekis.github.io/go-ledger/)**:", then 5 bullets
matching the site's sidebar groups (Get started, Using Ledger, Operators, Reference, Security), each with a link and a
one-line list of what is inside. Then one line for the engineering docs: "[Architecture decisions](docs/decisions/README.md) ·
[verification report](docs/verification-report.md) · [changelog](CHANGELOG.md)". The 19-row table of `docs/` files goes.

### 2.9 `## Status and limitations`

"Ledger 0.1.0 is the first release." Then **6** bullets with the highest-impact limitations, worded from the current
list:

1. Matching safeguards aren't proof of payment: rules and models only suggest, duplicate payments aren't detected, and
   matching is one-to-one only.
2. Enable Banking and the model providers have been tested only with fixtures, never against live services.
3. OIDC supports one provider and was tested only against a fake one.
4. The manual accessibility pass hasn't been done.
5. Several limits are proposals, not measured values.
6. The presets were available as titles only.

Then: "The full list, with what was and was not verified: [known limitations](site link) and the
[verification report](docs/verification-report.md)."

**Every** limitation in the current README must survive on the site's limitations page (Section 5.4), so nothing is
lost by shortening this section.

### 2.10 `## Security`

Two sentences: read the [security model](site `/security/`) before exposing Ledger; the management listener is
unauthenticated by design and must stay on loopback or a private network. Report vulnerabilities as CONTRIBUTING
describes. Ledger has no SECURITY.md; adding one is out of scope here, so don't link to it.

### 2.11 `## Contributing` and `## Licence`

"See [CONTRIBUTING.md](CONTRIBUTING.md)." Then "[Apache License 2.0](LICENSE). See also [NOTICE](NOTICE) and
[THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md)." Keep the British "Licence" heading the repository uses.

### 2.12 Content that leaves the README, and where it lives

| Current README section | Destination (already exists unless marked) |
|---|---|
| Features table | Key features bullets (2.4) + site feature cards |
| Install: archives, container, build from source | `site/guide/install.md` |
| Quick start steps 1–4 (precedence, KEK, bootstrap token) | `site/guide/getting-started.md`, `site/guide/configuration.md`; root-token bootstrap → `site/security/auth.md` (includes docs/auth.md) |
| Connect a bank (YAML) | `site/guide/enable-banking.md` |
| Configuration | `site/guide/configuration.md` |
| Security notes | **new** `site/security/index.md` (5.3) |
| Operations | `site/operators/operations.md`, `backup-restore.md` |
| Management API, Terraform, MCP | `site/reference/*` |
| Development | **new** `site/development/building.md` (5.3) + CONTRIBUTING |
| Documentation table | 2.8 |

Before you delete a sentence, check that its fact is on the destination page. Add it there if it is missing.

## 3. Site theme changes

### 3.1 `site/.vitepress/config.mts`

- `head`: add `['link', { rel: 'icon', type: 'image/png', sizes: '32x32', href: '/go-ledger/logo/logo-32.png' }]`,
  `['link', { rel: 'apple-touch-icon', href: '/go-ledger/logo/logo-256.png' }]` and `['meta', { name: 'theme-color', content: '#011627' }]`.
- `description`: "A self-hosted personal finance app: recurring commitments, imported bank balances and explainable
  payment matching, month by month."
- `lang: 'en-US'` (as in the references).
- `nav` and `sidebar`: Section 4.
- `footer`: keep the message as it is, and add `copyright: 'Ledger contributors'`.
- `outline: { level: [2, 3] }` (the same meaning, in the references' form).
- Leave alone: `base`, `cleanUrls`, `srcExclude`, `markdown` (both themes and `rewriteDocLinks`), `search`, `editLink`,
  `socialLinks` and the appearance default.

### 3.2 `site/.vitepress/theme/custom.css`

1. **Delete** the `--vp-font-family-base` / `--vp-font-family-mono` block, so VitePress's bundled Inter and its mono
   stack apply (D2).
2. Add to `:root` (light):
   `--vp-home-hero-image-background-image: linear-gradient(-45deg, rgb(11 110 99 / 0.30) 50%, rgb(107 75 184 / 0.26) 50%);`,
   `--vp-home-hero-image-filter: blur(56px);` and `--ld-shot-border: #c9d3de;`.
3. Add to `.dark`:
   `--vp-home-hero-image-background-image: linear-gradient(-45deg, rgb(127 219 202 / 0.28) 50%, rgb(199 146 234 / 0.26) 50%);`
   and `--ld-shot-border: #1d3b53;`.
4. Screenshots: `.shot img` becomes `border: 1px solid var(--ld-shot-border); border-radius: 8px; box-shadow: 0 6px 24px rgb(1 22 39 / 0.10);`.
   `.shot figcaption` becomes `text-align: center; font-size: 14px;` (centred, as in the references). Keep the
   light/dark switching rules.
5. Home layout and gallery, copied from HallPass with an `ld-` prefix:
   ```css
   .ld-home { max-width: 1152px; margin: 0 auto; padding: 0 24px 48px; }
   @media (min-width: 640px) { .ld-home { padding: 0 48px 64px; } }
   .ld-home h2 { margin-top: 48px; border-top: 0; }
   .ld-gallery { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 440px), 1fr)); gap: 8px 24px; }
   .ld-gallery .shot { margin: 8px 0; }
   ```
6. Code contrast, copied from SpaceMan (it uses the same code themes as Ledger):
   `:root:not(.dark) { --vp-code-block-bg: #ffffff; }` and
   `.dark .vp-code span[style*="#637777" i] { --shiki-dark: #8b9fae !important; color: #8b9fae !important; }`.
   Night Owl's comment colour #637777 is 4.0:1 on its own background, below WCAG AA.
7. Keep the 6 px radius on code blocks, tables and custom blocks (the app's 4–8 px rule).

### 3.3 Components

- `Shot.vue`: unchanged (WebP, always themed, with a full-size link). The `width` prop stays for phone shots.
- **New** `Flow.vue`: copy the structure of HallPass's `site/.vitepress/theme/Flow.vue` (Apache-2.0, same author; add a
  one-line attribution comment, as SpaceMan does) and register it in `theme/index.ts` with `app.component('Flow', Flow)`.
  Its content is in 6.2.

## 4. Information architecture

Top nav (5 items, as in both references):

| Text | Link |
|---|---|
| Get started | `/guide/what-is-ledger` |
| Guide | `/guide/monthly-view` |
| Operators | `/operators/operations` |
| Reference | `/reference/api` |
| Security | `/security/` |

Sidebar (one sidebar for the whole site, as now). **New** means a new page; **retitled** means the same file and URL
with a new title.

| Group | Item text | Route | Change |
|---|---|---|---|
| Get started | What is Ledger? | `/guide/what-is-ledger` | **new** (5.1) |
| | Concepts | `/guide/concepts` | **new** (5.2) |
| | Install | `/guide/install` | kept, content fix (5.4) |
| | First run | `/guide/getting-started` | **retitled** (H1 "First run") |
| | Configuration | `/guide/configuration` | kept |
| | Connect a bank | `/guide/enable-banking` | **retitled** (H1 "Connect a bank (Enable Banking)") |
| | Known limitations | `/development/limitations` | moved to the end of the group, URL kept |
| Using Ledger | The monthly view | `/guide/monthly-view` | reordered: the centre of the journey goes first |
| | The outlook | `/guide/outlook` | |
| | Commitments | `/guide/commitments` | |
| | Payment matches and corrections | `/guide/payment-matches` | |
| | Accounts and transactions | `/guide/accounts-transactions` | |
| | Suggestions and alerts | `/guide/suggestions` | |
| | Exchange rates | `/guide/rates` | |
| | Merchants and organisation | `/guide/merchants-organisation` | |
| | Settings and rules | `/guide/settings` | |
| | Sign in and two-factor | `/guide/sign-in` | |
| Operators | Operations, metrics and health | `/operators/operations` | kept |
| | Backup and restore | `/operators/backup-restore` | kept |
| Reference | API and OpenAPI | `/reference/api` | kept |
| | Terraform provider | `/reference/terraform` | kept |
| | MCP server | `/reference/mcp` | kept |
| Security | Security model | `/security/` | **new** (5.3) |
| | Authentication, tokens and recovery | `/security/auth` | kept |
| | Single sign-on (OIDC) | `/security/oidc` | kept |
| Development | Building and testing | `/development/building` | **new** (5.3) |
| | Architecture decisions | `/development/decisions` | kept |
| | Licence | `/development/licence` | kept |

The sidebar no longer has an item that links back to the home page ("What Ledger is" → `/`).

Every page that is a step in a sequence ends with a `Next: [Title](link).` line, as HallPass's pages do:
What is Ledger? → Concepts → Install → First run → Connect a bank → The monthly view.

## 5. New and changed pages

Use the guide pages' tone: short sentences, plain words, and facts that can be checked in `docs/`. Don't invent
behaviour. Each new page links to its source docs.

### 5.1 `guide/what-is-ledger.md` (about 400 words; the model is HallPass's "What is HallPass?")

- H1 "What is Ledger?" and a one-paragraph definition (from the README intro).
- `## The problem`: 4 bullets with bold leads (bills are spread across months and banks; the bank app doesn't know which
  bill a payment settled; balances aren't plans; spreadsheets drift).
- `## What Ledger changes`: a two-column table, "Without Ledger | With Ledger", with 6 rows: commitments recorded once;
  bank data imported and labelled with its age; payments matched to bills, with a reason; corrections stored beside the
  bank facts, and undoable; a month view of paid, upcoming and overdue; an outlook per currency.
- `<Shot name="month" …/>` with a caption of at most 8 words.
- `## What Ledger is not`: bullets. **Not a guarantee of spendable money** (the safety sentence, verbatim). Not
  multi-user SaaS: it is built for one person on their own machine. Not a bank: provider access is read-only, and it
  never collects bank credentials. Not proof of payment (matching safeguards).
- `## Status`: "The current release is **0.1.0**." Link to the known limitations and the verification report.
- `Next: [Concepts](/guide/concepts).`

### 5.2 `guide/concepts.md` (about 500 words)

One `###` section per term, 2–4 sentences each, with wording taken from `docs/` and the ADRs:

- **Bank facts** vs **your records** (the separation rule).
- **Commitment** and **occurrence**.
- **Status**: paid, upcoming, overdue, deferred, not recorded.
- **Provenance**: bank, manual, override.
- **Match**: auto-confirmed, suggested, user; unconfirm and unmatch.
- **Freshness**: fresh, stale, disconnected, failed.
- **Money and currency**: exact decimals; no combining currencies without a rate and date.
- **Outlook**: the safety sentence again, verbatim.

Add the current home page's "How the pieces fit" bullets here (6.2). End with a link to the monthly view.

### 5.3 `security/index.md` and `development/building.md`

- `security/index.md`, "Security model":
  - `## Read this first`: one paragraph.
  - `## What Ledger protects`: secrets only from the environment or files; tokens hashed and shown once; Argon2id
    passwords and TOTP; the KEK encrypts TOTP and integration secrets; the audit log.
  - `## What it does not`: unencrypted backups; the unauthenticated management listener; the username lockout; release
    tags with no approval gate; the Terraform state holding a generated token.
  - `## Reporting vulnerabilities`.

  Sources: the README's "Security notes", `docs/auth.md` and the limitations page.
- `development/building.md`, "Building and testing": the README's Development code block and paragraph verbatim, plus
  links to CONTRIBUTING and to `site/README.md` (the screenshot pipeline) as GitHub URLs.

### 5.4 Accuracy fixes found while comparing (do them in the same change)

Release state on 2026-11-30:

- The v0.1.0 GitHub release is published, with linux amd64/arm64 and darwin arm64 archives, `checksums.txt` and SBOMs.
- Docker Hub has `aurimasniekis/ledger:0.1.0` and `latest`.
- The Terraform provider has a v0.1.0 GitHub release, but the Terraform Registry returns 404 for `aurimasniekis/ledger`.

Check these again when you implement, then:

- README: drop "is not published yet … building from source is the only working path".
- `site/guide/install.md`: remove the "Check that a release exists" warning. Use `0.1.0` in the examples, or keep
  `<version>` with a link to the latest release.
- `site/development/limitations.md`, "Delivery": rewrite the first bullet to say what is still not done (at least the
  Registry listing). **Add** the README limitations the page lacks today:
  - the Enable Banking Terms of Service "Restriction of Use" section hasn't been read;
  - the Terraform provider keeps a generated API token in state;
  - anyone who can push a `v*` tag starts the release workflow, with no approval gate;
  - the host command can't list or revoke tokens.

  The page must end up with every limitation in the current README.
- The README Quick start uses `auth set-password --create administrator` (the site's path). The root-token bootstrap with
  `token create --root` stays documented on `/security/auth`: check that it is there.

## 6. Landing page (`site/index.md`)

### 6.1 Hero and features (front matter; exact copy)

```yaml
---
layout: home
title: Ledger
hero:
  name: Ledger
  text: Paid, upcoming and overdue, every month
  tagline: >-
    Record your recurring commitments once. Ledger imports your bank accounts, matches payments to bills only when it
    can explain why, and shows each month against your balances. Self-hosted: one Go binary, SQLite, the web UI embedded.
  image:
    src: /logo.svg
    alt: Ledger
  actions:
    - theme: brand
      text: Get started
      link: /guide/what-is-ledger
    - theme: alt
      text: Install
      link: /guide/install
    - theme: alt
      text: Known limitations
      link: /development/limitations

features:
  - title: Bank data, as the bank sent it
    details: >-
      Accounts, balances and transactions are imported through Enable Banking and kept read-only, with the
      provider's identifiers, the source amounts and the time they were fetched. Re-importing never duplicates.
  - title: Commitments recorded once
    details: >-
      Services, servers, domains, subscriptions and debt repayments, each with an amount, a currency and a
      schedule. Ledger builds every month's occurrences, and a late one can be planned for a later date.
  - title: The month at a glance
    details: >-
      Each occurrence is paid, upcoming or overdue, with where its status came from: the bank, a manual payment or
      your override. Unpaid items from earlier months are carried in.
  - title: An outlook, never a promise
    details: >-
      The commitments still due, compared with each balance and its date, per currency. It is never a guarantee of
      money that is safe to spend.
  - title: Matching you can check and undo
    details: >-
      Ledger confirms a payment on its own only when the amount, currency and date match exactly and nothing else
      competes. Everything else waits for you, and every decision can be corrected.
  - title: Freshness you can see
    details: >-
      Every figure says how old it is. When a bank or rate service is down, Ledger keeps working from its own data
      and marks it stale, disconnected or failed.
  - title: Built for automation
    details: >-
      A versioned Management API with OpenAPI, a command-line client, a Terraform provider and an MCP server, all
      with the same permissions. Optional Pulse events.
  - title: Honest about its limits
    details: >-
      Matching safeguards are not proof of payment, and bank access was tested only with fixtures. The limitations
      page lists what Ledger does not do, and what is still undecided.
---
```

Check the cards' facts against `docs/rules.md`, ADR-0039 and ADR-0042 before you merge. In particular, state the
auto-confirm condition (exact amount, same currency, booked, within three days, one candidate on each side) as those
docs state it. If "Re-importing never duplicates" overstates the idempotency guarantee, reword it to match
`docs/enable-banking.md`.

### 6.2 Body (replace everything after the front matter)

The wrapper is `<div class="vp-doc ld-home">` … `</div>`. The inline `style=` goes. Sections in order:

1. `## What the outlook means`: **keep the current text and `::: warning` block exactly**. It is the first thing under
   the cards on purpose.
2. `## How it works`: `<Flow />`, then 4 numbered steps (the same as README 2.4, with site links).
   `Flow.vue` is laid out like HallPass's: viewBox `0 0 900 330`, the same box and arrow classes, and themed through
   `--vp-c-*` variables.
   - Left box: title "Your bank", sub-lines "via Enable Banking" / "you authorise at the bank".
   - Centre box (main, brand-soft fill): title "Ledger", sub-lines "bank facts, kept as received" / "your commitments
     and corrections" / "matching · freshness · audit".
   - Right box: title "Month and outlook", sub-lines "paid · upcoming · overdue" / "still due vs balances".
   - Bottom box (under the centre): title "You", sub-line "web UI · CLI · API · Terraform · MCP". An arrow up, labelled
     "record, correct, undo".
   - An arrow from left to centre labelled "read-only import". An arrow from centre to right labelled "per currency, dated".
   - `<title>` (the accessible name): "Ledger imports read-only bank data, keeps your commitments and corrections beside
     it, and shows the month and the outlook per currency. It never presents money as safe to spend."
3. `## See it`:
   - `<Shot name="month" …>` at full width. Keep the current alt text. Caption: "The monthly view (invented data)".
   - `<div class="ld-gallery">` with 4 shots and these captions: `outlook` "The outlook against recorded commitments",
     `matches` "Payment matches waiting for review", `commitments` "Recurring commitments", `accounts` "Imported
     accounts with their age". Alt text is descriptive, taken from `docs/SCREENSHOTS.md` (the check needs at least 10
     characters).
   - `<Shot name="month-mobile" :width="390" …>` with the caption "On a phone".
   - One line under it: "Screenshots are the real UI from the offline test harness: the real binary, a simulated bank and
     invented data."
4. `## Where to go next`: 3 bullets. New here: What is Ledger? and Concepts. Ready to install: Install, then First run.
   Automating it: API, Terraform, MCP.

The current "How the pieces fit" bullets move to `guide/concepts.md`: bank facts vs corrections, local data during
outages, and nothing hidden. Their content stays on the site.

Target: the home page fits within about 1.5 screens at 1440×900 above "See it", and nothing scrolls sideways at 390 px.

## 7. Assets

| Asset | Path | Spec |
|---|---|---|
| Logo (vector) | `site/public/logo.svg` (replaces the current one) | The SVG below |
| Logo PNGs | `site/public/logo/logo-{16,32,48,64,128,256,512,1024}.png` | Rendered from the SVG once with `sharp` (already a site dependency), as HallPass ships them. A one-off command in the PR description is enough; no script needs committing |
| Flow diagram | `site/.vitepress/theme/Flow.vue` | 6.2 |
| README diagram | mermaid in `README.md` | 2.4 |
| Screenshots | the existing `site/public/screenshots/*.webp` | **No new captures needed.** The README and home page use only shots already in the inventory |

The logo is 64×64: a navy rounded square whose rows echo paid ✓, upcoming ● and overdue ▲. It works on light and dark
backgrounds. [logo-proposal.webp](readme-site-style/logo-proposal.webp) renders it at 256, 32 and 16 px on white and on navy, next to the HallPass
and SpaceMan marks and Ledger's current mark.

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="14" fill="#011627"/>
  <path d="M12 20.5l4 4 7.5-8" fill="none" stroke="#7fdbca" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M31 20.5h21" stroke="#7fdbca" stroke-width="4" stroke-linecap="round"/>
  <circle cx="17.5" cy="33" r="4" fill="#82aaff"/>
  <path d="M31 33h21" stroke="#5f7e97" stroke-width="4" stroke-linecap="round"/>
  <path d="M17.5 41.5l5 8.5h-10z" fill="#ecc48d" stroke="#ecc48d" stroke-width="1.5" stroke-linejoin="round"/>
  <path d="M31 45.5h13" stroke="#5f7e97" stroke-width="4" stroke-linecap="round"/>
</svg>
```

## 8. What must be kept

- **The safety statement, verbatim**, in the README (2.2), the home page's "What the outlook means" block, the outlook
  guide, the footer message, What is Ledger? and Concepts. It must never be paraphrased as "available", "spendable",
  "safe", "free money" or similar. Feature card 4 says "never a guarantee of money that is safe to spend".
- **The limitations**: shortened in the README, complete on the site (5.4). Nothing is dropped.
- **Accurate content**: the guide pages, the doc includes, the decisions index, the screenshot inventory check, the
  "Ledger never asks for your bank credentials" wording, and the statement that the bank and model integrations were
  tested only with fixtures.
- **Provenance and freshness language**: "bank facts" vs "your corrections"; stale, disconnected, failed.
- ADR-0086's pipeline: WebP shots, `check-shots.mjs`, `make docs-screenshots` and the Pages workflow.

## 9. Not in scope

- No change to the app UI, the screenshot harness or the Pages workflow.
- No mermaid plugin on the site (the diagram is a Vue SVG, as in HallPass). No search-button replacement: axe reports
  no violation on the default one (ADR-0086).
- No SECURITY.md, FAQ or troubleshooting page: they have no source content yet. If the operator wants them, they are a
  follow-up.
- No terminal screenshots like HallPass's `agent-*.png`: Ledger has no agent-facing terminal story worth a picture yet.

## 10. Implementation tasks (suggested order)

| # | Task | Files | Done when |
|---|---|---|---|
| T1 | Logo and theme | `site/public/logo.svg`, `site/public/logo/*.png`, `custom.css`, `config.mts` (head, footer, lang, outline), `Flow.vue`, `theme/index.ts`; ADR-0086 point 3 amended for Inter | `make docs-build` passes; the hero shows the logo with a glow in both themes; the code comment colour is at least 4.5:1 |
| T2 | Home page | `site/index.md` | Section 6 copy in place; 8 cards; Flow; gallery; safety block unchanged; no sideways scroll at 390 px; `check-shots` passes |
| T3 | IA and new pages | `config.mts` nav and sidebar; `guide/what-is-ledger.md`, `guide/concepts.md`, `security/index.md`, `development/building.md`; retitles; Next links; 5.4 fixes | The sidebar matches Section 4; no dead links (the build fails on them); every README limitation is on the limitations page |
| T4 | README | `README.md` | Section 2 order; 1,100–1,400 words of rendered text; the picture renders in GitHub's light and dark modes; every link resolves |

T1 comes first. T2 and T3 can run in parallel after it. T4 needs T3's new routes, because the README links to
`/security/` and `/guide/what-is-ledger`. One worker could do all four in one PR. A reviewer compares the result with
the images in [readme-site-style/](readme-site-style/) and with this spec.

**Verification for the implementor:**

1. Run `make docs-install && make docs-build`, then `cd site && pnpm preview`.
2. Screenshot the home page at 1440 and 390 px in both themes.
3. Check the README on GitHub in light and dark, from the PR's rich diff or the pushed branch.
4. Confirm the dead-link and alt-text checks pass, and run axe on the home page.

## 11. Risks

- **Font change (D2)**: with Inter, the site's font differs from the app's system font. It is cosmetic and a one-line
  revert.
- **README images change over time**: the README shows `month-*.webp`, which changes whenever `make docs-screenshots`
  runs. That is intended, because it keeps showing the real UI.
- **Facts on the cards**: the cards make product claims. T2's reviewer checks each against `docs/` (the note in 6.1).
- **Release facts drift**: 5.4 records the state on 2026-11-30. Recheck it when implementing.
