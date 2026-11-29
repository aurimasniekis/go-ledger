// Offline tests for the licence generator helpers (OP4). Run: node --test scripts/licences/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUNDLED_BUILD_OUTPUT, bodyId, checkDrift, classifyText, copyrightLines, fenceFor, goModRequires, licenceBody, parseLockfile, tableKeys } from './generate.mjs';

const MIT = 'MIT License\n\nCopyright (c) 2020 Example Author\n\nPermission is hereby granted, free of charge, to any person';
const BSD3 = 'Copyright 2009 The Go Authors.\n\nRedistribution and use in source and binary forms, with or without\nNeither the name of Google LLC nor the names';
const APACHE = '                                 Apache License\n                           Version 2.0, January 2004';

test('classifyText recognises the licences shipped by the dependency set', () => {
  assert.equal(classifyText(MIT), 'MIT');
  assert.equal(classifyText(BSD3), 'BSD-3-Clause');
  assert.equal(classifyText('Redistribution and use in source and binary forms\nwithout the name clause'), 'BSD-2-Clause');
  assert.equal(classifyText(APACHE), 'Apache-2.0');
  assert.equal(classifyText('Mozilla Public License Version 2.0'), 'MPL-2.0');
  assert.equal(classifyText('Permission to use, copy, modify, and/or distribute this software for any purpose'), 'ISC');
  assert.equal(classifyText('This is free and unencumbered software released into the public domain.'), 'Unlicense');
});

test('classifyText returns UNKNOWN rather than guessing', () => {
  assert.equal(classifyText('Some proprietary terms'), 'UNKNOWN');
});

test('copyrightLines keeps every distinct copyright line', () => {
  assert.deepEqual(copyrightLines(MIT), ['Copyright (c) 2020 Example Author']);
  const many = 'Copyright 2001 A\nCopyright 2002 B\nCopyright 2003 C\nCopyright 2004 D\nCopyright 2001 A';
  assert.deepEqual(copyrightLines(many), ['Copyright 2001 A', 'Copyright 2002 B', 'Copyright 2003 C', 'Copyright 2004 D']);
  const six = ['Klaus Post', 'The Snappy-Go Authors', 'The filepathx Authors', 'D', 'E', 'F'].map((h) => 'Copyright (c) 2015 ' + h);
  assert.deepEqual(copyrightLines(six.join('\n') + '\n' + MIT), [...six, 'Copyright (c) 2020 Example Author']);
});

test('fenceFor outgrows backtick runs inside the text', () => {
  assert.equal(fenceFor('plain'), '```');
  assert.equal(fenceFor('a\n```text\nb\n```'), '````');
});

test('equal licence bodies share an id whatever their copyright lines', () => {
  const other = MIT.replace('2020 Example Author', '2024 Someone Else');
  assert.equal(bodyId(MIT), bodyId(other));
  assert.notEqual(bodyId(MIT), bodyId(BSD3));
  assert.ok(!licenceBody(MIT).includes('Copyright'));
});

test('goModRequires reads single and block require directives, direct and indirect', () => {
  const gomod = 'module example.com/m\n\ngo 1.27\n\nrequire example.com/single v1.0.0\n\nrequire (\n\texample.com/a v1.2.3\n\texample.com/b v2.0.0 // indirect\n)\n';
  assert.deepEqual(goModRequires(gomod), ['example.com/single', 'example.com/a', 'example.com/b']);
});

const MIT_FULL = `MIT License

Copyright (c) 2020 Example Author

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction.

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.`;

const BSD3_FULL = `Copyright (c) 2009 The Go Authors. All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

   * Redistributions of source code must retain the above copyright
notice, this list of conditions and the following disclaimer.
   * Redistributions in binary form must reproduce the above copyright
notice, this list of conditions and the following disclaimer in the
documentation and/or other materials provided with the distribution.
   * Neither the name of Google LLC nor the names of its contributors may be used.`;

test('licenceBody drops notice lines only: MIT and BSD-3 conditions survive', () => {
  const mit = licenceBody(MIT_FULL);
  assert.ok(mit.includes('The above copyright notice and this permission notice shall be included in all'));
  assert.ok(!mit.includes('Example Author'));
  const bsd = licenceBody(BSD3_FULL);
  assert.ok(bsd.includes('Redistributions of source code must retain the above copyright'));
  assert.ok(bsd.includes('Redistributions in binary form must reproduce the above copyright'));
  assert.ok(bsd.includes('this list of conditions and the following disclaimer in the'));
  assert.ok(!bsd.includes('2009 The Go Authors'));
});

test('copyrightLines ignores condition sentences and prose that mention copyright', () => {
  assert.deepEqual(copyrightLines(MIT_FULL), ['Copyright (c) 2020 Example Author']);
  assert.deepEqual(copyrightLines(BSD3_FULL), ['Copyright (c) 2009 The Go Authors. All rights reserved.']);
  assert.deepEqual(copyrightLines('with the additional\ncopyright staring in 2011 when the project was ported over:\nCopyright 2011-2016 Canonical Ltd.'), ['Copyright 2011-2016 Canonical Ltd.']);
});

test('classifyText labels dual MIT and Apache texts, including the short Apache header', () => {
  const yaml = MIT_FULL + '\n\nLicensed under the Apache License, Version 2.0 (the "License");';
  assert.equal(classifyText(yaml), 'Apache-2.0 + MIT');
});

const LOCK = `---
lockfileVersion: '9.0'

importers:

  .:
    packageManagerDependencies:
      pnpm:
        specifier: 1.0.0
        version: 1.0.0

---
lockfileVersion: '9.0'

importers:

  .:
    dependencies:
      react:
        specifier: 1.0.0
        version: 1.0.0(peer@2.0.0)
    devDependencies:
      vite:
        specifier: 3.0.0
        version: 3.0.0

snapshots:

  react@1.0.0(peer@2.0.0):
    dependencies:
      '@scope/dep': 4.0.0
    optionalDependencies:
      opt: 5.0.0

  '@scope/dep@4.0.0': {}

  opt@5.0.0: {}

  vite@3.0.0:
    dependencies:
      devonly: 6.0.0

  devonly@6.0.0: {}
`;

test('parseLockfile returns the production closure and every locked package', () => {
  const { prod, all } = parseLockfile(LOCK);
  assert.deepEqual([...prod.keys()].sort(), ['@scope/dep', 'opt', 'react']);
  assert.deepEqual([...all.get('vite')], ['3.0.0']);
  assert.ok(!prod.has('devonly'));
});

test('tableKeys reads name and version of a section table', () => {
  const md = '# T\n\n## Go modules compiled into x\n\n| Module | Version | L |\n|---|---|---|\n| a/b | v1 | MIT |\n\n## Other\n\n| c | v2 | MIT |\n';
  assert.deepEqual(tableKeys(md, '## Go modules compiled'), ['a/b@v1']);
  assert.equal(tableKeys(md, '## Missing'), null);
});

test('bundled build output allowlist names tailwindcss', () => {
  assert.ok(BUNDLED_BUILD_OUTPUT.includes('tailwindcss'));
});

test('THIRD_PARTY_LICENSES.md is in step with the compiled Go set (all release targets) and the production web set', () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  assert.deepEqual(checkDrift(root), []);
});
