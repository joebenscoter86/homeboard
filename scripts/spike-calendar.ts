// Phase 0 spike: proves a service account can read a personal Gmail calendar that was shared with
// it, and write to the shared Family calendar. Run by hand at the Phase 0 gate (PRD §14, 0b):
//
//   npx tsx scripts/spike-calendar.ts --read <calendar id> --family <calendar id>
//
// Reads the service-account key from private/sa-key.json (gitignored). It prints counts and field
// NAMES only: never an event title or any other value, and never a calendar id. This is a Node
// script. The worker does not import it, and the worker typecheck does not include it.

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { makeTokenSource } from '../src/google/auth';
import { deleteEvent, GoogleApiError, insertEvent, listEvents, type GEvent } from '../src/google/calendar';

const SCOPE = 'https://www.googleapis.com/auth/calendar.events';
const SPIKE_TITLE = 'Homeboard spike';
const KEY_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'private', 'sa-key.json');
const DAY_MS = 24 * 60 * 60 * 1000;

const USAGE = [
  'Usage: npx tsx scripts/spike-calendar.ts --read <calendar id> --family <calendar id>',
  '',
  '  --read    a personal calendar shared with the service account at "See event details"',
  '  --family  the Family calendar, shared with the service account at "Make changes to events"',
  '',
  'The service-account key is read from private/sa-key.json.',
].join('\n');

const NO_KEY_MESSAGE = [
  `Service-account key not found: ${KEY_PATH}`,
  'Create a JSON key for the service account (Google Cloud console > IAM & Admin > Service Accounts >',
  'Keys > Add key > Create new key > JSON) and save it at private/sa-key.json in the repo root.',
  'The private/ folder is gitignored.',
].join('\n');

type Step = 'token' | 'list' | 'insert' | 'delete';

/** What to check when Google answers 403 or 404 at a step. */
const SHARING_HINT: Partial<Record<Step, string>> = {
  list: 'the --read calendar is shared with the service account email at "See event details".',
  insert: 'the --family calendar is shared with the service account email at "Make changes to events".',
  delete: 'the --family calendar is shared with the service account email at "Make changes to events".',
};

function parseCalendars(argv: string[]): { read: string; family: string } | null {
  try {
    const { values } = parseArgs({
      args: argv,
      options: { read: { type: 'string' }, family: { type: 'string' } },
      strict: true,
    });
    if (values.read && values.family) return { read: values.read, family: values.family };
  } catch {
    // An unknown flag, a stray argument or a flag with no value: show the usage instead.
  }
  return null;
}

/** Counts and field names only, so nothing private reaches the terminal. */
function reportList(events: GEvent[]): void {
  const byVisibility = new Map<string, number>();
  for (const event of events) {
    const visibility = event.visibility ?? 'default';
    byVisibility.set(visibility, (byVisibility.get(visibility) ?? 0) + 1);
  }
  const breakdown = [...byVisibility].map(([visibility, count]) => `${visibility} ${count}`).join(', ');
  console.log(`list: ${events.length} events in the next 7 days on the --read calendar`);
  if (events.length > 0) console.log(`  visibility: ${breakdown}`);
  console.log(`  events with no title: ${events.filter((event) => !event.summary).length}`);

  const hidden = events.filter((event) => event.visibility === 'private' || event.visibility === 'confidential');
  if (hidden.length === 0) {
    console.log('  no private or confidential events in this window. To see what a reader gets for one,');
    console.log('  mark an upcoming event private on the --read calendar and run the spike again.');
    return;
  }
  console.log('  fields returned for each private or confidential event:');
  hidden.forEach((event, i) => {
    console.log(`    ${i + 1}. ${event.visibility}: ${Object.keys(event).join(',')}`);
  });
}

function reportFailure(step: Step, err: unknown, leftoverEventId: string | undefined): void {
  const status = err instanceof GoogleApiError ? ` (HTTP ${err.status})` : '';
  console.error(`SPIKE FAILED at step "${step}"${status}`);
  console.error(`  ${err instanceof Error ? err.message : 'unknown error'}`);
  if (step === 'token') {
    console.error('  check that private/sa-key.json is the service account JSON key, and that the');
    console.error('  Google Calendar API is enabled on its project.');
  } else if (err instanceof GoogleApiError && (err.status === 403 || err.status === 404)) {
    console.error(`  check that ${SHARING_HINT[step]}`);
  }
  if (leftoverEventId) {
    console.error(`  The "${SPIKE_TITLE}" event (id ${leftoverEventId}) is still on the --family calendar.`);
    console.error('  Delete it by hand.');
  }
}

async function main(argv: string[]): Promise<number> {
  const calendars = parseCalendars(argv);
  if (!calendars) {
    console.error(USAGE);
    return 2;
  }

  let keyJson: string;
  try {
    keyJson = readFileSync(KEY_PATH, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    console.error(code === 'ENOENT' ? NO_KEY_MESSAGE : `Cannot read ${KEY_PATH} (${code ?? 'unknown error'}).`);
    return 2;
  }

  let step: Step = 'token';
  let createdEventId: string | undefined;
  try {
    const token = await makeTokenSource(keyJson, [SCOPE])();
    console.log('token: OK');

    step = 'list';
    const now = Date.now();
    const events = await listEvents(
      token,
      calendars.read,
      new Date(now).toISOString(),
      new Date(now + 7 * DAY_MS).toISOString(),
    );
    reportList(events);

    step = 'insert';
    const start = new Date(now + 60 * 60 * 1000);
    const end = new Date(start.getTime() + 30 * 60 * 1000);
    const created = await insertEvent(token, calendars.family, {
      summary: SPIKE_TITLE,
      start: { dateTime: start.toISOString() },
      end: { dateTime: end.toISOString() },
    });
    createdEventId = created.id;
    console.log(`insert: OK, created "${SPIKE_TITLE}" on the --family calendar`);

    step = 'delete';
    await deleteEvent(token, calendars.family, created.id);
    createdEventId = undefined;
    console.log('delete: OK, removed it again');

    console.log('SPIKE OK');
    return 0;
  } catch (err) {
    reportFailure(step, err, createdEventId);
    return 1;
  }
}

process.exitCode = await main(process.argv.slice(2));
