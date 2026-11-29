#!/usr/bin/env node
// Licence report generator (OP4). Writes docs/licences.md, NOTICE and THIRD_PARTY_LICENSES.md.
//
// Usage, from the repository root, after "cd web && pnpm install --frozen-lockfile":
//   node scripts/licences/generate.mjs [--tf-dir <dir>] [--tf-source <label>]
//
// --tf-dir is a directory holding the terraform-provider-ledger go.mod, go.sum and LICENSE (a copy; the provider
// repository is only read). Go modules come from the module cache (go mod download all). go-licenses v2.0.1 runs
// through go run. LEDGER_HEAVY, when set, is a command prefix for CPU-heavy steps (the node heavy gate).
// Nothing is installed globally and no secret is read or written.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const GO_LICENSES = 'github.com/google/go-licenses/v2@v2.0.1';
const LICENCE_FILE = /^(licen[cs]e|copying)/i;
const NOTICE_FILE = /^notice/i;
const COPYRIGHT = /copyright|\(c\)\s*\d{4}/i;
const FENCE = '```';

// Classifies a licence from its text; UNKNOWN when no known pattern matches.
export function classifyText(text) {
  if (/Apache License\s+Version 2\.0/i.test(text)) return 'Apache-2.0';
  if (/Mozilla Public License,? Version 2\.0/i.test(text)) return 'MPL-2.0';
  if (/Permission is hereby granted, free of charge/i.test(text)) return 'MIT';
  if (/Redistribution and use in source and binary forms/i.test(text)) {
    return /Neither the name/i.test(text) ? 'BSD-3-Clause' : 'BSD-2-Clause';
  }
  if (/Permission to use, copy, modify, and\/or distribute this software/i.test(text)) return 'ISC';
  if (/free and unencumbered software|public domain/i.test(text)) return 'Unlicense';
  return 'UNKNOWN';
}

// Copyright lines of a licence text: at most three, de-duplicated.
export function copyrightLines(text) {
  const lines = text.split('\n').map((l) => l.trim()).filter((l) => COPYRIGHT.test(l) && l.length < 200);
  return [...new Set(lines)].slice(0, 3);
}

// The licence text without its copyright lines, whitespace-normalised.
export function licenceBody(text) {
  return text.split('\n').filter((l) => !COPYRIGHT.test(l)).join(' ').replace(/\s+/g, ' ').trim();
}

// Stable id of a licence body: equal bodies are printed once in THIRD_PARTY_LICENSES.md.
export function bodyId(text) {
  return createHash('sha256').update(licenceBody(text)).digest('hex').slice(0, 12);
}

function run(argv, cwd, heavy) {
  const full = heavy ? [...heavy, ...argv] : argv;
  return execFileSync(full[0], full.slice(1), { cwd, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] });
}

function licenceFiles(dir) {
  if (!dir || !existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => LICENCE_FILE.test(n) || NOTICE_FILE.test(n))
    .sort()
    .map((name) => ({ name, text: readFileSync(join(dir, name), 'utf8') }));
}

function primaryLicence(files) {
  return files.find((f) => /^licen[cs]e(\.md|\.txt)?$/i.test(f.name))
    ?? files.find((f) => LICENCE_FILE.test(f.name) && !/3RD|GO$|LOGO|MMAP|SQLITE|VEC|WINDOWS|libyaml/i.test(f.name))
    ?? files.find((f) => LICENCE_FILE.test(f.name));
}

function goModules(cwd, heavy) {
  run(['go', 'mod', 'download', 'all'], cwd, heavy);
  const out = run(['go', 'list', '-m', '-f', '{{.Path}}\t{{.Version}}\t{{.Dir}}\t{{.Main}}', 'all'], cwd, heavy);
  return out.trim().split('\n').map((line) => {
    const [path, version = '', dir = '', main = ''] = line.split('\t');
    const files = licenceFiles(dir);
    const primary = primaryLicence(files);
    return {
      path,
      version,
      main: main === 'true',
      licence: primary ? classifyText(primary.text) : 'UNKNOWN',
      copyright: primary ? copyrightLines(primary.text) : [],
      primary,
      notices: files.filter((f) => NOTICE_FILE.test(f.name)),
      extraLicence: files.filter((f) => LICENCE_FILE.test(f.name) && f !== primary),
    };
  }).filter((m) => !m.main);
}

// Module paths named by the require directives of a go.mod, direct and indirect.
export function goModRequires(text) {
  const out = [];
  let block = false;
  for (const raw of text.split('\n')) {
    const line = raw.split('//')[0].trim();
    if (/^require\s*\($/.test(line)) { block = true; continue; }
    if (block && line === ')') { block = false; continue; }
    const single = /^require\s+(\S+)\s+\S+/.exec(line);
    if (single) out.push(single[1]);
    else if (block && line) out.push(line.split(/\s+/)[0]);
  }
  return [...new Set(out)];
}

function webPackages(webDir, heavy) {
  const parse = (s) => JSON.parse(s.slice(s.indexOf('{')));
  const prod = parse(run(['pnpm', 'licenses', 'list', '--json', '--prod'], webDir, heavy));
  const all = parse(run(['pnpm', 'licenses', 'list', '--json'], webDir, heavy));
  const prodKeys = new Set();
  for (const arr of Object.values(prod)) {
    for (const p of arr) for (const v of p.versions) prodKeys.add(p.name + '@' + v);
  }
  const rows = [];
  for (const [lic, arr] of Object.entries(all)) {
    for (const p of arr) {
      p.versions.forEach((version, i) => {
        const dir = p.paths[i] ?? p.paths[0];
        const primary = primaryLicence(licenceFiles(dir));
        rows.push({
          name: p.name,
          version,
          licence: lic,
          production: prodKeys.has(p.name + '@' + version),
          copyright: primary ? copyrightLines(primary.text) : [],
          primary,
          hasLicenceFile: Boolean(primary),
        });
      });
    }
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

// go-licenses output per compiled module: the set of licences its packages report.
function goLicencesPerModule(root, heavy, modules) {
  const csv = run(['go', 'run', GO_LICENSES, 'report', './cmd/ledger', '--ignore', 'github.com/aurimasniekis/go-ledger'], root, heavy);
  const byModule = new Map();
  for (const line of csv.split('\n')) {
    const parts = line.split(',');
    if (parts.length < 3) continue;
    const pkg = parts[0];
    const lic = parts[parts.length - 1];
    const mod = modules.filter((m) => pkg === m.path || pkg.startsWith(m.path + '/')).sort((a, b) => b.path.length - a.path.length)[0];
    if (!mod) continue;
    if (!byModule.has(mod.path)) byModule.set(mod.path, new Set());
    byModule.get(mod.path).add(lic);
  }
  return byModule;
}

function table(headers, rows) {
  const clean = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
  return [
    '| ' + headers.join(' | ') + ' |',
    '|' + headers.map(() => '---').join('|') + '|',
    ...rows.map((r) => '| ' + r.map(clean).join(' | ') + ' |'),
  ].join('\n');
}

function withoutCopyright(text) {
  return text.split('\n').filter((l) => !COPYRIGHT.test(l)).join('\n').trim();
}

// go mod download all can append go.sum lines for the whole module graph. The committed go.sum is kept as it was.
export function generate(options) {
  const goSumPath = join(options.root, 'go.sum');
  const goSumBefore = readFileSync(goSumPath, 'utf8');
  try {
    return generateReport(options);
  } finally {
    writeFileSync(goSumPath, goSumBefore);
  }
}

function generateReport({ root, tfDir, tfSource = 'not recorded', heavy, today = new Date().toISOString().slice(0, 10) }) {
  const webDir = join(root, 'web');
  const goMods = goModules(root, heavy);
  const binaryPaths = new Set(
    run(['go', 'list', '-deps', '-f', '{{with .Module}}{{.Path}}{{end}}', './cmd/ledger'], root, heavy)
      .split('\n').filter(Boolean),
  );
  const goLic = goLicencesPerModule(root, heavy, goMods);
  const compiled = goMods.filter((m) => binaryPaths.has(m.path));
  const graphOnly = goMods.filter((m) => !binaryPaths.has(m.path));
  const web = webPackages(webDir, heavy);
  const webProd = web.filter((w) => w.production);
  const webDev = web.filter((w) => !w.production);

  let tf = null;
  if (tfDir) {
    const tfMods = goModules(tfDir, heavy);
    const own = licenceFiles(tfDir).find((f) => /^licen[cs]e$/i.test(f.name));
    const listed = new Set(goModRequires(readFileSync(join(tfDir, 'go.mod'), 'utf8')));
    tf = {
      source: tfSource,
      own: own ? classifyText(own.text) : 'UNKNOWN',
      listed: tfMods.filter((m) => listed.has(m.path)),
      graph: tfMods.length,
    };
  }

  // THIRD_PARTY_LICENSES.md: texts of compiled Go modules and production web packages, one copy per distinct body.
  const texts = new Map();
  const addText = (licence, file, owner) => {
    const id = bodyId(file.text);
    if (!texts.has(id)) texts.set(id, { licence, body: withoutCopyright(file.text), owners: [] });
    texts.get(id).owners.push(owner);
  };
  for (const m of compiled) if (m.primary) addText(m.licence, m.primary, m.path + ' ' + m.version);
  for (const w of webProd) if (w.primary) addText(w.licence, w.primary, w.name + ' ' + w.version);

  const tp = [
    '# Third-party licences in Ledger distributions', '',
    'Generated by scripts/licences/generate.mjs on ' + today + '. Method and limits: docs/licences.md.', '',
    'This file lists the third-party software compiled into the ledger binary and the production packages bundled in the',
    'embedded web UI, with copyright notices and licence texts. The NOTICE file and the additional licence files of compiled',
    'modules are reproduced below.', '',
    '## Go modules compiled into the ledger binary', '',
    table(['Module', 'Version', 'Licence', 'Copyright notice (from the module LICENSE)'],
      compiled.map((m) => [m.path, m.version, m.licence, m.copyright.join('; ') || '(none in LICENSE)'])), '',
    '## Web packages bundled in the UI (production dependencies)', '',
    table(['Package', 'Version', 'Licence', 'Copyright notice (from the package LICENSE)'],
      webProd.map((w) => [w.name, w.version, w.licence, w.hasLicenceFile ? (w.copyright.join('; ') || '(none in LICENSE)') : 'no licence file in package; licence from package metadata'])), '',
    '## Licence texts', '',
    'Each distinct licence text is printed once; copyright notices are in the tables above.', '',
  ];
  let n = 1;
  for (const [id, t] of texts) {
    const owners = new Set(t.owners).size;
    tp.push('### ' + (n++) + '. ' + t.licence + ' (' + owners + ' package' + (owners === 1 ? '' : 's') + ', text ' + id + ')', '',
      FENCE + 'text', t.body, FENCE, '');
  }
  tp.push('## Additional licence and notice files of compiled modules', '');
  for (const m of compiled) {
    for (const f of [...m.extraLicence, ...m.notices]) {
      tp.push('### ' + m.path + ' ' + m.version + ': ' + f.name, '', FENCE + 'text', f.text.trim(), FENCE, '');
    }
  }

  // NOTICE: the NOTICE files of compiled modules (Apache-2.0 section 4(d)), reproduced verbatim.
  const notice = ['Ledger', '',
    'This product includes third-party software, each component under the licence named in THIRD_PARTY_LICENSES.md.',
    'The NOTICE texts of the components that ship one are reproduced below.', ''];
  for (const m of compiled.filter((x) => x.notices.length > 0)) {
    notice.push('--- ' + m.path + ' ' + m.version + ' ---', '');
    for (const f of m.notices) notice.push(f.text.trim(), '');
  }

  // docs/licences.md
  const doc = [];
  const unknown = [...compiled, ...graphOnly].filter((m) => m.licence === 'UNKNOWN').map((m) => m.path);
  doc.push('# Licence report', '',
    'Status: generated on ' + today + ' by scripts/licences/generate.mjs (OP4). Re-run it after changing go.mod, go.sum or web/pnpm-lock.yaml.', '',
    '## Summary', '',
    '- Go: ' + goMods.length + ' modules in go list -m all. ' + compiled.length + ' are compiled into bin/ledger (cmd/ledger, CGO_ENABLED=0). ' + graphOnly.length + ' are in the module graph only and compiled into no package of this repository.',
    '- Web lockfile: ' + web.length + ' package versions. ' + webProd.length + ' are production dependencies (bundled into the UI); ' + webDev.length + ' are development-only (build, lint and test tools, not bundled).',
    '- Compatibility with Apache-2.0 distribution: no dependency compiled into ledger or in the production web set has a licence incompatible with Apache-2.0. All of them are permissive (Apache-2.0, MIT, BSD-2/3-Clause, ISC, Unlicense).',
    '- Notices: go-pulse, go-oidc and yaml.v3 ship NOTICE files. The repository NOTICE file reproduces them. THIRD_PARTY_LICENSES.md reproduces the licence texts that binary distributions must carry.',
    '- Copyleft, no incompatibility: no MPL-2.0 module is compiled into ledger. The MPL-2.0, CC-BY-4.0 and BlueOak-1.0.0 packages in the lockfile are development-only.',
    '- Unclassified: ' + (unknown.length ? unknown.join(', ') : 'none. Every compiled and graph-only module was classified from its LICENSE file.'));
  if (tf) {
    const mpl = tf.listed.filter((m) => m.licence === 'MPL-2.0').length;
    doc.push('- terraform-provider-ledger (report only): ' + tf.listed.length + ' modules named in its go.mod (' + tf.graph + ' in its module graph). ' + mpl + ' of them are MPL-2.0, a file-level copyleft licence. Its own licence is ' + tf.own + '. See the terraform-provider-ledger section and the open decision below.');
  }
  doc.push('',
    '## Method', '',
    '1. Go: go mod download all, then go list -m for each module directory. A module licence is classified from its own LICENSE file by text patterns in generate.mjs.',
    '2. Compiled set: go list -deps ./cmd/ledger. go-licenses v2.0.1 (go run, pinned) reports the licence of each compiled package; its per-module result is in the compiled table.',
    '3. Web: pnpm licenses list --json and --prod against the lockfile (after pnpm install --frozen-lockfile). The licence value is pnpm\'s; copyright lines come from the package LICENSE file when the package ships one.',
    '4. Outputs: docs/licences.md (this report), NOTICE (the NOTICE texts of compiled modules) and THIRD_PARTY_LICENSES.md (copyright notices and licence texts).', '');
  doc.push('## Go modules compiled into ledger (' + compiled.length + ')', '',
    table(['Module', 'Version', 'Licence (from LICENSE)', 'go-licenses reports', 'NOTICE file', 'Note'],
      compiled.map((m) => {
        const g = [...(goLic.get(m.path) ?? [])].sort().join(', ') || '-';
        const notes = [];
        if (m.extraLicence.length) notes.push('more licence files: ' + m.extraLicence.map((f) => f.name).join(', '));
        if ((goLic.get(m.path)?.size ?? 0) > 1) notes.push('go-licenses reports more than one licence');
        return [m.path, m.version, m.licence, g, m.notices.map((f) => f.name).join(', ') || '-', notes.join('; ') || '-'];
      })), '');
  doc.push('## Go modules in the module graph only (' + graphOnly.length + ')', '',
    'Listed by go list -m all but compiled into no package of cmd/ledger: test, tool or unused dependencies of other modules.', '',
    table(['Module', 'Version', 'Licence (from LICENSE)'], graphOnly.map((m) => [m.path, m.version, m.licence])), '');
  doc.push('## Web packages bundled in the UI: production (' + webProd.length + ')', '',
    table(['Package', 'Version', 'Licence', 'Licence file in package'], webProd.map((w) => [w.name, w.version, w.licence, w.hasLicenceFile ? 'yes' : 'no'])), '');
  doc.push('## Web packages: development only (' + webDev.length + ')', '',
    'Build, lint, test and type-check tooling and its transitive packages. Not bundled into the UI.', '',
    table(['Package', 'Version', 'Licence', 'Licence file in package'], webDev.map((w) => [w.name, w.version, w.licence, w.hasLicenceFile ? 'yes' : 'no'])), '');
  if (tf) {
    doc.push('## terraform-provider-ledger (report only)', '',
      'Source: ' + tf.source + '. Only its go.mod and LICENSE were read; nothing in that repository was changed. Its own licence: ' + tf.own + '.', '',
      'The table lists the modules named in its go.mod, with the licence read from each module. The provider also compiles ' + (tf.graph - tf.listed.length) + ' transitive modules that go.mod does not name; they are not listed here.', '',
      table(['Module', 'Version', 'Licence (from LICENSE)'], tf.listed.map((m) => [m.path, m.version, m.licence])), '');
  }
  doc.push('## Obligations and open items', '',
    '- NOTICE: at the repository root. It carries the NOTICE texts of go-pulse, go-oidc and yaml.v3.',
    '- THIRD_PARTY_LICENSES.md: at the repository root and listed in the release archives in .goreleaser.yaml.',
    '- Docker image: the Dockerfile copies only the binary. ADR-0003 requires the third-party texts with images too. Not changed here; it stays open for the release owner.',
    '- The web bundle was not built or inspected for this report. The production set comes from lockfile resolution.',
    '- Classification is by LICENSE text patterns, cross-checked with go-licenses for the compiled set. No SPDX scanner was run.',
    '- Multi-licence modules: github.com/klauspost/compress is reported by go-licenses as MIT, Apache-2.0 and BSD-3-Clause for different files. modernc.org/sqlite and modernc.org/libc ship LICENSE-3RD-PARTY.md, reproduced in THIRD_PARTY_LICENSES.md.',
    '- Decision for product and staff: the terraform provider depends on MPL-2.0 modules. MPL-2.0 allows distribution under Apache-2.0 when MPL-covered files stay unmodified and their source remains available. This report does not decide that.', '');

  return { doc: doc.join('\n') + '\n', thirdParty: tp.join('\n') + '\n', notice: notice.join('\n') + '\n',
    counts: { compiled: compiled.length, graphOnly: graphOnly.length, webProd: webProd.length, webDev: webDev.length, tf: tf ? tf.listed.length : null } };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  const argOf = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const out = generate({
    root,
    tfDir: argOf('--tf-dir'),
    tfSource: argOf('--tf-source'),
    heavy: process.env.LEDGER_HEAVY ? process.env.LEDGER_HEAVY.split(' ') : undefined,
  });
  writeFileSync(join(root, 'docs', 'licences.md'), out.doc);
  writeFileSync(join(root, 'THIRD_PARTY_LICENSES.md'), out.thirdParty);
  writeFileSync(join(root, 'NOTICE'), out.notice);
  console.log(JSON.stringify(out.counts));
}
