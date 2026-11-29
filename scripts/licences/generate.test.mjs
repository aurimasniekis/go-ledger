// Offline tests for the licence generator helpers (OP4). Run: node --test scripts/licences/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bodyId, classifyText, copyrightLines, goModRequires, licenceBody } from './generate.mjs';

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

test('copyrightLines keeps distinct copyright lines, at most three', () => {
  assert.deepEqual(copyrightLines(MIT), ['Copyright (c) 2020 Example Author']);
  const many = 'Copyright 2001 A\nCopyright 2002 B\nCopyright 2003 C\nCopyright 2004 D\nCopyright 2001 A';
  assert.deepEqual(copyrightLines(many), ['Copyright 2001 A', 'Copyright 2002 B', 'Copyright 2003 C']);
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
