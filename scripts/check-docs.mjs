#!/usr/bin/env node
// Docs checker: relative links and images resolve, required sections exist, and (optionally) no
// household value from a private denylist appears in any tracked text file.
//
//   node scripts/check-docs.mjs [--root <dir>] [--denylist <file>]
//
// Failures print as `file:line: reason` and exit 1. No dependencies.
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** File -> headings it must contain. A heading counts when its text starts with the string, case-insensitive. */
export const REQUIRED_SECTIONS = {
  'README.md': [
    'What it is',
    'Honest numbers',
    'Two ways to get this',
    'How it works',
    'Credits',
    'Support',
    'License',
  ],
  'CLAUDE.md': [
    'What this is',
    'Rules',
    'Before anything: which frame?',
    'Order of work',
    'Stop-and-ask points',
    'Repo map',
  ],
  'docs/setup/google.md': [
    'Calendar inventory',
    'Service account',
    'Share your calendars',
    'Display modes',
    'Private events',
  ],
  'docs/setup/cloudflare.md': [
    'Plan',
    'Create D1 and R2',
    'Secrets',
    'Access',
    'Email routing (optional)',
    'Deploy',
    'Pair the frame',
  ],
  'docs/setup/frame.md': [
    'Buy',
    'Board check',
    'Backup',
    'Hack night',
    'Discovery',
    'Kiosk extras',
    'Recovery',
  ],
  'docs/setup/install.md': ['Fridge test', 'Magnets', 'Power', 'Heat', 'Soak test'],
  'SECURITY.md': ['Reporting a vulnerability', 'Threat model', 'Never post in an issue'],
};

const SKIPPED_PREFIXES = ['node_modules/', 'docs/research/'];
const skipped = (p) => p === 'node_modules' || SKIPPED_PREFIXES.some((s) => p.startsWith(s));

function parseArgs(argv) {
  const opts = { root: process.cwd(), denylist: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--root') opts.root = resolve(argv[++i] ?? '');
    else if (argv[i] === '--denylist') opts.denylist = resolve(argv[++i] ?? '');
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  return opts;
}

/** Tracked plus untracked-but-not-ignored files, as repo-relative posix paths. */
function listFiles(root) {
  const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return [...new Set(out.split('\0').filter(Boolean))].filter((p) => {
    if (p === 'node_modules' || p.startsWith('node_modules/')) return false;
    try {
      return lstatSync(resolve(root, p)).isFile();
    } catch {
      return false;
    }
  });
}

/** Yields [lineNumber, text] for lines outside fenced code blocks. */
function* proseLines(text) {
  let fence = null;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s{0,3}(`{3,}|~{3,})/.exec(lines[i]);
    if (m) {
      if (!fence) fence = m[1][0];
      else if (m[1][0] === fence) fence = null;
      continue;
    }
    if (!fence) yield [i + 1, lines[i]];
  }
}

const LINK_RE = /!?\[[^\]]*\]\(\s*(<[^>]*>|[^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;

function checkLinks(root, files, fileSet, dirSet, failures) {
  for (const file of files.filter((f) => f.toLowerCase().endsWith('.md'))) {
    const text = readFileSync(resolve(root, file), 'utf8');
    for (const [line, raw] of proseLines(text)) {
      const noCode = raw.replace(/`[^`]*`/g, '');
      for (const m of noCode.matchAll(LINK_RE)) {
        let target = m[1].replace(/^<|>$/g, '');
        if (!target || target.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//')) continue;
        target = target.replace(/[#?].*$/, '');
        if (!target) continue;
        try {
          target = decodeURIComponent(target);
        } catch {
          // keep the raw text
        }
        const rel = target.startsWith('/')
          ? posix.normalize(target.slice(1))
          : posix.normalize(posix.join(posix.dirname(file), target));
        const clean = rel.replace(/\/$/, '');
        if (clean.startsWith('..') || !(fileSet.has(clean) || dirSet.has(clean) || clean === '.')) {
          failures.push(`${file}:${line}: broken link to ${m[1]}`);
        }
      }
    }
  }
}

function checkSections(root, fileSet, failures) {
  for (const [file, headings] of Object.entries(REQUIRED_SECTIONS)) {
    if (!fileSet.has(file)) {
      failures.push(`${file}:1: required file is missing`);
      continue;
    }
    const found = [];
    for (const [, line] of proseLines(readFileSync(resolve(root, file), 'utf8'))) {
      const m = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
      if (m) found.push(m[1].toLowerCase());
    }
    for (const h of headings) {
      if (!found.some((f) => f.startsWith(h.toLowerCase()))) {
        failures.push(`${file}:1: missing required heading "${h}"`);
      }
    }
  }
}

function checkDenylist(root, files, denylistPath, failures) {
  if (!denylistPath) return;
  if (!existsSync(denylistPath)) {
    failures.push(`${denylistPath}:1: denylist file not found`);
    return;
  }
  const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const matchers = readFileSync(denylistPath, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) =>
      /^[A-Za-z]+$/.test(l)
        ? (line) => new RegExp(`(?<![A-Za-z])${esc(l)}(?![A-Za-z])`, 'i').test(line)
        : ((low) => (line) => line.toLowerCase().includes(low))(l.toLowerCase()),
    );
  const terms = matchers;
  if (terms.length === 0) return;
  for (const file of files) {
    const abs = resolve(root, file);
    if (abs === denylistPath) continue;
    const buf = readFileSync(abs);
    if (buf.subarray(0, 8000).includes(0)) continue; // binary
    const lines = buf.toString('utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      // Report the line only; never echo the matched household value.
      if (terms.some((m) => m(lines[i]))) failures.push(`${file}:${i + 1}: contains a denylisted value`);
    }
  }
}

export function checkDocs({ root, denylist = null }) {
  const all = listFiles(root); // link targets may live anywhere (docs/research included)
  const files = all.filter((p) => !skipped(p)); // but only these are scanned
  const fileSet = new Set(all);
  const dirSet = new Set();
  for (const f of all) {
    for (let d = posix.dirname(f); d && d !== '.'; d = posix.dirname(d)) dirSet.add(d);
  }
  const failures = [];
  checkLinks(root, files, fileSet, dirSet, failures);
  checkSections(root, fileSet, failures);
  checkDenylist(root, files, denylist, failures);
  return failures;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const failures = checkDocs(parseArgs(process.argv.slice(2)));
    if (failures.length) {
      console.error(failures.join('\n'));
      console.error(`\ncheck-docs: ${failures.length} problem(s)`);
      process.exit(1);
    }
    console.log('check-docs: ok');
  } catch (err) {
    console.error(`check-docs: ${err.message}`);
    process.exit(2);
  }
}
