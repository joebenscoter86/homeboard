// Loads the demo data (seed/demo.json) into the LOCAL database and photo bucket, for `npm run
// dev:worker` and for the repo's screenshots (docs/PRD.md section 18.2):
//
//   npm run db:migrate:local   # once
//   npm run seed:dev
//
// It adds two fictional people (Alex and Sam), two fictional calendars (one `events`, one `filming`,
// with the same sample events under separate ids, so the demo shows in Filming mode too, which hides
// the `events` calendars), a fridge note, and the two photos in test/fixtures as `demo` photos. Every
// seeded row has an id starting with `demo-`; running it again replaces those rows and touches nothing
// else. Events are placed on days counted from today in the household's time zone.
//
// Local only: `wrangler ... --local` is always passed, and any other target is refused. The pure part
// (`seedSql`) is tested in test/seed.test.ts; the rest is the calls to wrangler.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SETTINGS } from '../src/db/settings';
import { checkPhoto } from '../src/photos/jpeg';
import { localDate, zonedToUtc } from '../src/time/tz';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const NOTE_LIFETIME_MS = 24 * 3_600_000;

/** Throws unless the arguments describe a local run: nothing, or `--local`. */
export function assertLocal(argv) {
  for (const arg of argv) {
    if (arg === '--local') continue;
    if (/^--(remote|preview)\b/.test(arg)) {
      throw new Error(`seed:dev only seeds the local database and bucket, so it refuses ${arg}.`);
    }
    throw new Error(`unknown option ${arg}. seed:dev takes no options and always seeds the local database.`);
  }
}

/** A value as SQL text: strings quoted with their quotes doubled, flags as 0 or 1. */
function sql(value) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'boolean') return value ? '1' : '0';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`not a number: ${value}`);
    return String(value);
  }
  return `'${String(value).replaceAll("'", "''")}'`;
}

const insert = (table, columns, values) => `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${values.map(sql).join(', ')});`;
const inList = (ids) => ids.map(sql).join(', ');

/** `date` (`YYYY-MM-DD`) moved by `days` calendar days. */
function addDays(date, days) {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/**
 * The SQL that replaces the demo rows with the contents of `demo`, as of `now` (ms) in `tz`.
 * `photos` is what is known of the demo photos' files: `{ id, r2Key, width, height, bytes }` for each.
 * Foreign keys are respected: children are deleted first and parents inserted first.
 */
export function seedSql(demo, { now, tz, photos }) {
  const nowIso = new Date(now).toISOString();
  const today = localDate(now, tz);
  const personIds = new Set(demo.people.map((person) => person.id));
  const seenKeys = new Set();

  const statements = [
    `DELETE FROM events WHERE calendar_id IN (${inList(demo.calendars.map((c) => c.id))});`,
    `DELETE FROM calendars WHERE id IN (${inList(demo.calendars.map((c) => c.id))});`,
    `DELETE FROM people WHERE id IN (${inList(demo.people.map((p) => p.id))});`,
    `DELETE FROM notes WHERE id IN (${inList(demo.notes.map((n) => n.id))});`,
    `DELETE FROM photos WHERE id IN (${inList(demo.photos.map((p) => p.id))});`,
  ];

  for (const p of demo.people) {
    statements.push(insert('people', ['id', 'name', 'initial', 'color', 'sort'], [p.id, p.name, p.initial, p.color, p.sort]));
  }
  for (const c of demo.calendars) {
    statements.push(
      insert(
        'calendars',
        ['id', 'kind', 'source', 'label', 'person_id', 'role', 'writable', 'display_mode', 'last_ok_at'],
        [c.id, c.kind, c.source, c.label, null, c.role, 0, 'full', nowIso],
      ),
    );
  }

  for (const e of demo.events) {
    if (seenKeys.has(e.key)) throw new Error(`event key "${e.key}" is used twice`);
    seenKeys.add(e.key);
    for (const id of e.people) {
      if (!personIds.has(id)) throw new Error(`event "${e.key}" is for ${id}, who is not in the seed`);
    }
    const day = addDays(today, e.day);
    let start;
    let end;
    if (e.allDay) {
      start = day;
      end = addDays(day, e.days ?? 1);
    } else {
      start = zonedToUtc(day, e.start, tz);
      end = zonedToUtc(day, e.end, tz);
      if (Date.parse(end) < Date.parse(start)) throw new Error(`event "${e.key}" ends before it starts`);
    }
    // What the sync stores for a busy event: when, but no title and no place.
    const busy = e.busy === true;
    for (const c of demo.calendars) {
      statements.push(
        insert(
          'events',
          ['calendar_id', 'event_id', 'start', 'end', 'all_day', 'title', 'location', 'busy', 'people', 'pending', 'updated_at'],
          [c.id, `demo-${e.key}`, start, end, e.allDay === true, busy ? null : e.title, busy ? null : (e.location ?? null), busy, JSON.stringify(e.people), false, nowIso],
        ),
      );
    }
  }

  for (const n of demo.notes) {
    statements.push(
      insert(
        'notes',
        ['id', 'text', 'author', 'created_at', 'expires_at'],
        [n.id, n.text, n.author, new Date(now - n.minutesAgo * 60_000).toISOString(), new Date(now + NOTE_LIFETIME_MS).toISOString()],
      ),
    );
  }

  for (const entry of demo.photos) {
    const photo = photos.find((p) => p.id === entry.id);
    if (!photo) throw new Error(`no file information for photo ${entry.id}`);
    statements.push(
      insert(
        'photos',
        ['id', 'r2_key', 'source', 'sender', 'width', 'height', 'bytes', 'added_at', 'hidden'],
        [photo.id, photo.r2Key, 'demo', null, photo.width, photo.height, photo.bytes, nowIso, false],
      ),
    );
  }

  return `${statements.join('\n')}\n`;
}

// ---- the calls to wrangler ----

/**
 * Runs wrangler from the repo root and returns what it printed (its progress chatter is not shown, its
 * errors are). `--local` is on every call here, so nothing can reach a real database or bucket.
 */
function wrangler(args) {
  return execFileSync('npx', ['--no-install', 'wrangler', ...args, '--local'], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
}

/** JSONC as JSON: comments and trailing commas out, with strings left alone. */
function parseJsonc(text) {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      let j = i + 1;
      while (text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (ch === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2) + 1;
    } else {
      out += ch;
    }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

/** The name of the bucket behind the `PHOTOS` binding, from the local wrangler.jsonc. */
function photoBucket() {
  let config;
  try {
    config = parseJsonc(readFileSync(join(ROOT, 'wrangler.jsonc'), 'utf8'));
  } catch {
    throw new Error('Could not read wrangler.jsonc. Copy wrangler.example.jsonc to wrangler.jsonc first.');
  }
  const bucket = config.r2_buckets?.find((b) => b.binding === 'PHOTOS')?.bucket_name;
  if (!bucket) throw new Error('wrangler.jsonc has no r2_buckets entry with the binding PHOTOS.');
  return bucket;
}

/** The household's zone from the local settings, so events land on the days the display will show; the default if none is set. */
function householdZone() {
  let out;
  try {
    out = wrangler(['d1', 'execute', 'DB', '--json', '--command', "SELECT value FROM settings WHERE key = 'timezone'"]);
  } catch {
    throw new Error('Could not read the local database. Run `npm run db:migrate:local` first.');
  }
  try {
    const value = JSON.parse(out)[0]?.results?.[0]?.value;
    if (typeof value === 'string') return JSON.parse(value);
  } catch {
    // Fall through to the default.
  }
  return DEFAULT_SETTINGS.timezone;
}

function main(argv) {
  assertLocal(argv);
  const demo = JSON.parse(readFileSync(join(ROOT, 'seed', 'demo.json'), 'utf8'));
  const bucket = photoBucket();
  const tz = householdZone();

  const photos = demo.photos.map((entry) => {
    const file = join(ROOT, entry.file);
    const bytes = readFileSync(file);
    const check = checkPhoto(new Uint8Array(bytes));
    if (!check.ok) throw new Error(`${entry.file} is not a photo the display accepts: ${check.reason}`);
    return { id: entry.id, file, r2Key: `photos/${entry.id}.jpg`, width: check.width, height: check.height, bytes: bytes.byteLength };
  });

  const dir = mkdtempSync(join(tmpdir(), 'homeboard-seed-'));
  try {
    const file = join(dir, 'seed.sql');
    writeFileSync(file, seedSql(demo, { now: Date.now(), tz, photos }));
    wrangler(['d1', 'execute', 'DB', '--file', file]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  for (const photo of photos) {
    wrangler(['r2', 'object', 'put', `${bucket}/${photo.r2Key}`, '--file', photo.file, '--content-type', 'image/jpeg']);
  }
  console.log(`Seeded the local database and bucket (${demo.people.length} people, ${demo.events.length} events, ${photos.length} photos) in ${tz}.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
