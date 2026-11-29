import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REQUIRED_SECTIONS } from './check-docs.mjs';

const script = join(dirname(fileURLToPath(import.meta.url)), 'check-docs.mjs');

/** A git repo holding every required file with every required heading, plus `extra` files. */
function fixture(extra = {}, overrides = {}) {
  const root = mkdtempSync(join(tmpdir(), 'check-docs-'));
  execFileSync('git', ['init', '-q'], { cwd: root });
  const files = {};
  for (const [file, headings] of Object.entries(REQUIRED_SECTIONS)) {
    files[file] = headings.map((h) => `## ${h}\n\ntext\n`).join('\n');
  }
  Object.assign(files, overrides, extra);
  for (const [file, body] of Object.entries(files)) {
    if (body === null) continue;
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), body);
  }
  execFileSync('git', ['add', '-A'], { cwd: root });
  return root;
}

function run(root, args = []) {
  const r = spawnSync('node', [script, '--root', root, ...args], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout + r.stderr };
}

function withFixture(t, extra, overrides) {
  const root = fixture(extra, overrides);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('clean tree passes', (t) => {
  const root = withFixture(t, { 'notes.md': 'See [readme](README.md).\n' });
  const r = run(root);
  assert.equal(r.code, 0, r.out);
});

test('broken relative link fails', (t) => {
  const root = withFixture(t, { 'notes.md': 'one\n\n[gone](docs/nope.md)\n' });
  const r = run(root);
  assert.equal(r.code, 1);
  assert.match(r.out, /notes\.md:3/);
});

test('image link to missing png fails', (t) => {
  const root = withFixture(t, { 'notes.md': '![shot](img/missing.png)\n' });
  const r = run(root);
  assert.equal(r.code, 1);
  assert.match(r.out, /notes\.md:1/);
});

test('external links are not fetched', (t) => {
  const root = withFixture(t, {
    'notes.md': '[a](https://example.invalid/x) ![b](https://example.invalid/y.png) [c](mailto:a@b.c) [d](#top)\n',
  });
  const r = run(root);
  assert.equal(r.code, 0, r.out);
});

test('denylist hit fails', (t) => {
  const root = withFixture(t, { 'notes.txt': 'ok\ncontact alex@example.com\n' });
  const list = join(root, '..', `${root.split('/').pop()}-denylist.txt`);
  writeFileSync(list, 'alex@example.com\n');
  t.after(() => rmSync(list, { force: true }));
  const r = run(root, ['--denylist', list]);
  assert.equal(r.code, 1);
  assert.match(r.out, /notes\.txt:2/);
  assert.doesNotMatch(r.out, /alex@example\.com/);
});

test('denylist comments ignored', (t) => {
  const root = withFixture(t, { 'notes.txt': '# not a secret\nplain\n' });
  const list = join(root, '..', `${root.split('/').pop()}-denylist.txt`);
  writeFileSync(list, '# not a secret\n\n   \n');
  t.after(() => rmSync(list, { force: true }));
  const r = run(root, ['--denylist', list]);
  assert.equal(r.code, 0, r.out);
});

test('missing required heading fails', (t) => {
  const root = withFixture(t, {}, { 'SECURITY.md': '## Reporting a vulnerability\n\n## Threat model\n' });
  const r = run(root);
  assert.equal(r.code, 1);
  assert.match(r.out, /SECURITY\.md.*Never post in an issue/);
});

function denyRun(t, text, entry) {
  const root = withFixture(t, { 'notes.txt': text });
  const list = join(root, '..', `${root.split('/').pop()}-denylist.txt`);
  writeFileSync(list, `${entry}\n`);
  t.after(() => rmSync(list, { force: true }));
  return run(root, ['--denylist', list]);
}

test('single-word denylist entry matches whole words only', (t) => {
  assert.equal(denyRun(t, 'token broken\n', 'ken').code, 0);
  const r = denyRun(t, 'Ken called\n', 'ken');
  assert.equal(r.code, 1);
  assert.match(r.out, /notes\.txt:1/);
});

test('multi-char entries still match as substrings', (t) => {
  assert.equal(denyRun(t, 'host abc123.example.dev here\n', 'c123.example').code, 1);
  assert.equal(denyRun(t, 'id XYZ-99-ab\n', 'xyz-99').code, 1);
  assert.equal(denyRun(t, 'two words here\n', 'o words').code, 1);
});

test('denylist hit output never contains the denylisted value', (t) => {
  const r = denyRun(t, 'secret-host.example.net\n', 'secret-host.example.net');
  assert.equal(r.code, 1);
  assert.doesNotMatch(r.out, /secret-host/);
});
