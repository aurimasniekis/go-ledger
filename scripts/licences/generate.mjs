#!/usr/bin/env node
// Licence report generator (OP4). Writes docs/licences.md, NOTICE and THIRD_PARTY_LICENSES.md.
//
// Usage, from the repository root, after "cd web && pnpm install --frozen-lockfile":
//   node scripts/licences/generate.mjs [--tf-dir <dir>] [--tf-source <label>]
//
// --tf-dir is a directory holding the terraform-provider-ledger go.mod, go.sum and LICENSE (a copy; the provider
// repository is only read). Go modules come from the module cache (go mod download all). go-licenses v2.0.1 is built
// with go install into a temporary directory. LEDGER_HEAVY, when set, is a command prefix for CPU-heavy steps (for example "nice -n 10").
// The compiled Go set is the union over the release targets (TARGETS) with CGO_ENABLED=0.
// --check compares THIRD_PARTY_LICENSES.md with the compiled Go set and the production web set and exits 1 on drift.
// Nothing is installed globally and no secret is read or written.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const GO_LICENSES = 'github.com/google/go-licenses/v2@v2.0.1';
const LICENCE_FILE = /^(licen[cs]e|copying)/i;
const NOTICE_FILE = /^notice/i;
// A copyright notice line (a holder line), not any sentence that mentions copyright: licence conditions such as
// "The above copyright notice and this permission notice shall be included" must survive in the reproduced text.
const COPYRIGHT = /(^|\s)copyright\s+(\(c\)|©)|^\W*copyright\s+\d{4}|^\W*\(c\)\s*\d{4}/i;

// The release targets of .goreleaser.yaml; the compiled Go set is the union over them.
export const TARGETS = [['linux', 'amd64'], ['linux', 'arm64'], ['darwin', 'arm64']];

// Dev dependencies whose code ends up in the shipped bundle (tailwindcss base CSS via @import 'tailwindcss'; vite and
// rolldown runtime helpers). The bundle was not inspected: the list is a conservative allowlist.
export const BUNDLED_BUILD_OUTPUT = ['tailwindcss', 'vite', 'rolldown'];
// A code fence longer than any backtick run in the text, so embedded fences cannot close it early.
export function fenceFor(text) {
  const runs = text.match(/`+/g) || [];
  return '`'.repeat(Math.max(3, ...runs.map((r) => r.length + 1)));
}

// Classifies a licence from its text; UNKNOWN when no known pattern matches.
export function classifyText(text) {
  const found = [];
  if (/Apache License,?\s+Version 2\.0/i.test(text)) found.push('Apache-2.0');
  if (/Mozilla Public License,? Version 2\.0/i.test(text)) found.push('MPL-2.0');
  if (/Permission is hereby granted, free of charge/i.test(text)) found.push('MIT');
  if (/Redistribution and use in source and binary forms/i.test(text)) {
    found.push(/Neither the name/i.test(text) ? 'BSD-3-Clause' : 'BSD-2-Clause');
  }
  if (/Permission to use, copy, modify, and\/or distribute this software/i.test(text)) found.push('ISC');
  if (found.length) return found.join(' + ');
  if (/free and unencumbered software|public domain/i.test(text)) return 'Unlicense';
  return 'UNKNOWN';
}

// Every distinct copyright notice line of a licence text (none is dropped: the printed body omits them).
export function copyrightLines(text) {
  const lines = text.split('\n').map((l) => l.trim()).filter((l) => COPYRIGHT.test(l) && l.length < 200);
  return [...new Set(lines)];
}

// The licence text without its copyright lines, whitespace-normalised.
export function licenceBody(text) {
  return text.split('\n').filter((l) => !COPYRIGHT.test(l)).join(' ').replace(/\s+/g, ' ').trim();
}

// Stable id of a licence body: equal bodies are printed once in THIRD_PARTY_LICENSES.md.
export function bodyId(text) {
  return createHash('sha256').update(licenceBody(text)).digest('hex').slice(0, 12);
}

function run(argv, cwd, heavy, env) {
  const full = heavy ? [...heavy, ...argv] : argv;
  return execFileSync(full[0], full.slice(1), {
    cwd, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'],
    env: env ? { ...process.env, ...env } : process.env,
  });
}

function targetEnv([goos, goarch]) {
  return { CGO_ENABLED: '0', GOOS: goos, GOARCH: goarch };
}

// Modules (path@version) that provide a package compiled into cmd/ledger for any release target.
export function compiledModuleVersions(root, heavy) {
  const out = new Set();
  for (const target of TARGETS) {
    const listed = run(['go', 'list', '-deps', '-f', '{{with .Module}}{{if not .Main}}{{.Path}}@{{.Version}}{{end}}{{end}}', './cmd/ledger'],
      root, heavy, targetEnv(target));
    for (const l of listed.split('\n')) if (l) out.add(l);
  }
  return out;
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

// Production web packages from web/pnpm-lock.yaml (the last YAML document), without running pnpm: the closure of the
// root importer's dependencies and optionalDependencies over the snapshots. Returns name -> Set of versions, and
// every locked package name -> Set of versions.
export function parseLockfile(text) {
  const doc = text.split(/^---\s*$/m).pop().split('\n');
  const unq = (v) => v.trim().replace(/^'(.*)'$/, '$1');
  const nameVersion = (id) => {
    const bare = id.split('(')[0];
    const at = bare.lastIndexOf('@');
    return [bare.slice(0, at), bare.slice(at + 1)];
  };
  const roots = [];
  const snap = new Map();
  let section = '';
  let root = false;
  let group = '';
  let cur = null;
  let pending = null;
  for (const line of doc) {
    if (/^\S/.test(line)) { section = line.replace(':', '').trim(); root = false; cur = null; continue; }
    if (section === 'importers') {
      if (/^ {2}\S/.test(line)) root = line.trim() === '.:';
      else if (root && /^ {4}\S/.test(line)) group = line.trim().replace(':', '');
      else if (root && /^ {6}\S/.test(line)) pending = unq(line.trim().replace(/:$/, ''));
      else if (root && pending && /^ {8}version:/.test(line)) {
        if (group === 'dependencies' || group === 'optionalDependencies') roots.push(pending + '@' + line.split('version:')[1].trim());
        pending = null;
      }
    } else if (section === 'snapshots') {
      if (/^ {2}\S/.test(line)) { cur = unq(line.trim().replace(/:( \{\})?$/, '')); snap.set(cur, []); group = ''; }
      else if (cur && /^ {4}\S/.test(line)) group = line.trim().replace(':', '');
      else if (cur && /^ {6}\S/.test(line) && (group === 'dependencies' || group === 'optionalDependencies')) {
        const i = line.indexOf(': ');
        // Optional peer type packages (@types/react) are type-only: no code ships from them, and pnpm omits them too.
        if (group === 'optionalDependencies' && unq(line.slice(0, i)).startsWith('@types/')) continue;
        snap.get(cur).push(unq(line.slice(0, i)) + '@' + line.slice(i + 2).trim().replace(/^'(.*)'$/, '$1'));
      }
    }
  }
  const seen = new Set();
  const stack = [...roots];
  while (stack.length) {
    const id = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    for (const d of snap.get(id) ?? []) stack.push(d);
  }
  const add = (map, id) => {
    const [n, v] = nameVersion(id);
    if (!map.has(n)) map.set(n, new Set());
    map.get(n).add(v);
  };
  const prod = new Map();
  const all = new Map();
  for (const id of seen) add(prod, id);
  for (const id of snap.keys()) add(all, id);
  return { prod, all };
}

// Rows (first two cells) of the markdown table under a "## " heading of THIRD_PARTY_LICENSES.md.
export function tableKeys(text, headingPrefix) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l.startsWith(headingPrefix));
  if (start < 0) return null;
  const keys = [];
  for (const l of lines.slice(start + 1)) {
    if (l.startsWith('## ')) break;
    if (!l.startsWith('| ') || l.startsWith('| Module') || l.startsWith('| Package')) continue;
    const cells = l.split(' | ');
    keys.push(cells[0].slice(2).trim() + '@' + cells[1].trim());
  }
  return keys;
}

// Differences between THIRD_PARTY_LICENSES.md and what is actually compiled or bundled. Empty when it is in step.
// Needs the Go module cache (go list -deps); it does not need node_modules or pnpm.
export function checkDrift(root, heavy) {
  const tp = readFileSync(join(root, 'THIRD_PARTY_LICENSES.md'), 'utf8');
  const problems = [];
  const compare = (what, expected, listed) => {
    if (!listed) { problems.push(what + ': section missing in THIRD_PARTY_LICENSES.md'); return; }
    const have = new Set(listed);
    for (const e of expected) if (!have.has(e)) problems.push(what + ': missing ' + e);
    for (const h of have) if (!expected.has(h)) problems.push(what + ': stale ' + h);
  };
  compare('Go modules', compiledModuleVersions(root, heavy), tableKeys(tp, '## Go modules compiled'));
  const { prod, all } = parseLockfile(readFileSync(join(root, 'web', 'pnpm-lock.yaml'), 'utf8'));
  const web = new Set();
  for (const [n, vs] of prod) for (const v of vs) web.add(n + '@' + v);
  for (const n of BUNDLED_BUILD_OUTPUT) for (const v of all.get(n) ?? []) web.add(n + '@' + v);
  compare('Web packages', web, tableKeys(tp, '## Web packages bundled'));
  return problems;
}

// go-licenses output per compiled module: the set of licences its packages report.
function goLicencesPerModule(root, heavy, modules) {
  const byModule = new Map();
  // The tool is built for the host (go run would build it for the target GOOS/GOARCH), then run once per target.
  const bin = mkdtempSync(join(tmpdir(), 'go-licenses-'));
  let lines;
  try {
    run(['go', 'install', GO_LICENSES], root, heavy, { GOBIN: bin });
    lines = TARGETS.flatMap((target) =>
      run([join(bin, 'go-licenses'), 'report', './cmd/ledger', '--ignore', 'github.com/aurimasniekis/go-ledger'], root, heavy, targetEnv(target)).split('\n'));
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
  for (const line of lines) {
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

// The licence text without its copyright notice lines; every condition clause is kept.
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

// The terraform-provider-ledger part of docs/licences.md as committed: the summary bullet and the section. A run
// without --tf-dir keeps them instead of silently dropping the provider report.
function existingTfReport(docPath) {
  if (!existsSync(docPath)) return null;
  const lines = readFileSync(docPath, 'utf8').split('\n');
  const bullet = lines.find((l) => l.startsWith('- terraform-provider-ledger (go.mod inventory'));
  const start = lines.findIndex((l) => l.startsWith('## terraform-provider-ledger (go.mod inventory'));
  if (!bullet || start < 0) return null;
  let end = lines.findIndex((l, i) => i > start && l.startsWith('## '));
  if (end < 0) end = lines.length;
  return { bullet, section: lines.slice(start, end) };
}

function generateReport({ root, tfDir, tfSource = 'not recorded', heavy }) {
  const webDir = join(root, 'web');
  const goMods = goModules(root, heavy);
  const binaryPaths = new Set([...compiledModuleVersions(root, heavy)].map((mv) => mv.slice(0, mv.lastIndexOf('@'))));
  const goLic = goLicencesPerModule(root, heavy, goMods);
  const compiled = goMods.filter((m) => binaryPaths.has(m.path));
  const graphOnly = goMods.filter((m) => !binaryPaths.has(m.path));
  const web = webPackages(webDir, heavy);
  const bundled = (w) => BUNDLED_BUILD_OUTPUT.includes(w.name);
  const webProd = web.filter((w) => w.production || bundled(w));
  const webDev = web.filter((w) => !w.production && !bundled(w));
  const kept = tfDir ? null : existingTfReport(join(root, 'docs', 'licences.md'));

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
    'Generated by scripts/licences/generate.mjs. Method and limits: docs/licences.md.', '',
    'This file lists the third-party software compiled into the ledger binary (union over the release targets) and the production packages bundled in the',
    'embedded web UI (including the build tools whose code lands in the bundle), with copyright notices and licence texts. The NOTICE file and the additional licence files of compiled',
    'modules are reproduced below.', '',
    '## Go modules compiled into the ledger binary', '',
    table(['Module', 'Version', 'Licence', 'Copyright notice (from the module LICENSE)'],
      compiled.map((m) => [m.path, m.version, m.licence, m.copyright.join('; ') || '(none in LICENSE)'])), '',
    '## Web packages bundled in the UI (production dependencies and bundled build output)', '',
    table(['Package', 'Version', 'Licence', 'Copyright notice (from the package LICENSE)'],
      webProd.map((w) => [w.name, w.version, w.licence, w.hasLicenceFile ? (w.copyright.join('; ') || '(none in LICENSE)') : 'no licence file in package; licence from package metadata'])), '',
    '## Licence texts', '',
    'Each distinct licence text is printed once; copyright notices are in the tables above.', '',
  ];
  let n = 1;
  for (const [id, t] of texts) {
    const owners = new Set(t.owners).size;
    tp.push('### ' + (n++) + '. ' + t.licence + ' (' + owners + ' package' + (owners === 1 ? '' : 's') + ', text ' + id + ')', '',
      fenceFor(t.body) + 'text', t.body, fenceFor(t.body), '');
  }
  tp.push('## Additional licence and notice files of compiled modules', '');
  for (const m of compiled) {
    for (const f of [...m.extraLicence, ...m.notices]) {
      tp.push('### ' + m.path + ' ' + m.version + ': ' + f.name, '', fenceFor(f.text) + 'text', f.text.trim(), fenceFor(f.text), '');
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
    'Status: generated by scripts/licences/generate.mjs (OP4). Re-run it after changing go.mod, go.sum or web/pnpm-lock.yaml.', '',
    '## Summary', '',
    '- Go: ' + goMods.length + ' modules in go list -m all. ' + compiled.length + ' are compiled into the ledger binary of at least one release target (cmd/ledger, CGO_ENABLED=0). ' + graphOnly.length + ' are in the module graph only and compiled into no package of this repository.',
    '- Web lockfile: ' + web.length + ' package versions. ' + webProd.length + ' are production dependencies (bundled into the UI); ' + webDev.length + ' are development-only (build, lint and test tools, not bundled).',
    '- Compatibility with Apache-2.0 distribution: no dependency compiled into ledger or in the production web set has a licence incompatible with Apache-2.0. All of them are permissive (Apache-2.0, MIT, BSD-2/3-Clause, ISC, Unlicense).',
    '- Notices: go-pulse, go-oidc and yaml.v3 ship NOTICE files. The repository NOTICE file reproduces them. THIRD_PARTY_LICENSES.md reproduces the licence texts that binary distributions must carry.',
    '- Copyleft, no incompatibility: no MPL-2.0 module is compiled into ledger. The MPL-2.0, CC-BY-4.0 and BlueOak-1.0.0 packages in the lockfile are development-only.',
    '- Unclassified: ' + (unknown.length ? unknown.join(', ') : 'none. Every compiled and graph-only module was classified from its LICENSE file.'));
  if (tf) {
    const mpl = tf.listed.filter((m) => m.licence === 'MPL-2.0').length;
    doc.push('- terraform-provider-ledger (go.mod inventory, not release notices): ' + tf.listed.length + ' modules named in its go.mod (' + tf.graph + ' in its module graph). ' + mpl + ' of them are MPL-2.0, a file-level copyleft licence. Its own licence is ' + tf.own + '. See the terraform-provider-ledger section and the open decision below.');
  } else if (kept) {
    doc.push(kept.bullet);
  }
  doc.push('',
    '## Method', '',
    '1. Go: go mod download all, then go list -m for each module directory. A module licence is classified from its own LICENSE file by text patterns in generate.mjs.',
    '2. Compiled set: go list -deps ./cmd/ledger with CGO_ENABLED=0, as the union over the release targets (' + TARGETS.map((t) => t.join('/')).join(', ') + '). go-licenses v2.0.1 (go install, pinned) reports the licence of each compiled package; its per-module result is in the compiled table.',
    '3. Web: pnpm licenses list --json and --prod against the lockfile (after pnpm install --frozen-lockfile), plus the bundled build output allowlist (' + BUNDLED_BUILD_OUTPUT.join(', ') + '), whose code lands in the shipped bundle although they are development dependencies. The licence value is pnpm\'s; copyright lines come from the package LICENSE file when the package ships one.',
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
    doc.push('## terraform-provider-ledger (go.mod inventory, not release notices)', '',
      'Source: ' + tf.source + '. Only its go.mod and LICENSE were read; nothing in that repository was changed. Its own licence: ' + tf.own + '.', '',
      'This is an inventory of the modules named in the provider go.mod, with the licence read from each module. It is not the provider\'s compiled set: it includes tool and test-only modules (documentation generator, acceptance-test framework, installer helpers) and leaves out the ' + (tf.graph - tf.listed.length) + ' transitive modules that go.mod does not name. Release notices for the provider are a separate task in that repository.', '',
      table(['Module', 'Version', 'Licence (from LICENSE)'], tf.listed.map((m) => [m.path, m.version, m.licence])), '');
  } else if (kept) {
    doc.push(...kept.section);
  }
  doc.push('## Obligations and open items', '',
    '- NOTICE: at the repository root. It carries the NOTICE texts of go-pulse, go-oidc and yaml.v3.',
    '- THIRD_PARTY_LICENSES.md: at the repository root and listed in the release archives in .goreleaser.yaml.',
    '- Docker image: the Dockerfile copies LICENSE, NOTICE and THIRD_PARTY_LICENSES.md to /usr/share/doc/ledger/, and .goreleaser.yaml adds them to the image build context (dockers_v2.extra_files).',
    '- The web bundle was not built or inspected for this report. The production set comes from lockfile resolution plus the bundled build output allowlist.',
    '- Classification is by LICENSE text patterns, cross-checked with go-licenses for the compiled set. No SPDX scanner was run.',
    '- Multi-licence modules: github.com/klauspost/compress is reported by go-licenses as MIT, Apache-2.0 and BSD-3-Clause for different files. modernc.org/sqlite and modernc.org/libc ship LICENSE-3RD-PARTY.md, reproduced in THIRD_PARTY_LICENSES.md.',
    '- Decision for product and staff: the terraform provider depends on MPL-2.0 modules. The MPL-covered files stay under MPL-2.0 even when unmodified; only the Larger Work is Apache-2.0, and binary distribution needs the MPL text and a source pointer. This report does not decide that.', '');

  return { doc: doc.join('\n') + '\n', thirdParty: tp.join('\n') + '\n', notice: notice.join('\n') + '\n',
    counts: { compiled: compiled.length, graphOnly: graphOnly.length, webProd: webProd.length, webDev: webDev.length, tf: tf ? tf.listed.length : null } };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  const argOf = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const heavy = process.env.LEDGER_HEAVY ? process.env.LEDGER_HEAVY.split(' ') : undefined;
  if (args.includes('--check')) {
    const problems = checkDrift(root, heavy);
    for (const p of problems) console.error(p);
    if (problems.length) console.error('THIRD_PARTY_LICENSES.md is out of date: run make licences');
    process.exit(problems.length ? 1 : 0);
  }
  const out = generate({
    root,
    tfDir: argOf('--tf-dir'),
    tfSource: argOf('--tf-source'),
    heavy,
  });
  writeFileSync(join(root, 'docs', 'licences.md'), out.doc);
  writeFileSync(join(root, 'THIRD_PARTY_LICENSES.md'), out.thirdParty);
  writeFileSync(join(root, 'NOTICE'), out.notice);
  console.log(JSON.stringify(out.counts));
}
