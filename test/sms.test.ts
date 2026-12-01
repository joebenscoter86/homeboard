// The public Telnyx webhook, `POST /api/sms/telnyx`: each step of its guard, in order, and what a
// text that passes them all puts on the fridge. A fixed test keypair stands in for Telnyx's.
import { beforeAll, describe, expect, it } from 'vitest';
import { getNotesRev, listNotes } from '../src/db/repos';
import { setSetting } from '../src/db/settings';
import type { Env } from '../src/env';
import { createApp } from '../src/worker';
import { makeD1 } from './helpers/d1';

const SMS_NUMBER = '+15550100099';
const ALEX = '+15550100001';
const SAM = '+15550100002';
const STRANGER = '+15550100003';
const HOUR_MS = 3_600_000;

const b64 = (bytes: ArrayBuffer | Uint8Array): string => btoa(String.fromCharCode(...new Uint8Array(bytes)));

let publicKeyB64: string;
let privateKey: CryptoKey;
beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  publicKeyB64 = b64(await crypto.subtle.exportKey('raw', pair.publicKey));
  privateKey = pair.privateKey;
});

const signed = async (timestamp: string, body: string, key = privateKey): Promise<string> =>
  b64(await crypto.subtle.sign({ name: 'Ed25519' }, key, new TextEncoder().encode(`${timestamp}|${body}`)));

let eventCount = 0;
/** A webhook body in Telnyx's shape. */
function event(fields: { id?: string; type?: string; from?: string; to?: string; text?: string } = {}): string {
  return JSON.stringify({
    data: {
      event_type: fields.type ?? 'message.received',
      id: fields.id ?? `evt-${++eventCount}`,
      payload: {
        from: { phone_number: fields.from ?? ALEX },
        to: [{ phone_number: fields.to ?? SMS_NUMBER }],
        text: fields.text ?? 'buy milk',
      },
    },
  });
}

async function setup(options: { publicKey?: boolean } = {}) {
  const db = makeD1();
  await setSetting(db, 'smsNumber', SMS_NUMBER);
  await setSetting(db, 'smsSenders', [{ phone: ALEX, name: 'Alex' }, { phone: SAM, name: 'Sam' }]);
  const env = { DB: db, APP_VERSION: 'test', ...(options.publicKey === false ? {} : { TELNYX_PUBLIC_KEY: publicKeyB64 }) } as unknown as Env;
  const app = createApp();

  /**
   * Posts `body` to the webhook. It is signed with the test key at the current time unless `sign` is
   * false; `ts` replaces the timestamp (signed as given), `key` signs with another private key, and
   * `headers` adds or replaces headers.
   */
  const send = async (
    body: string,
    opts: { sign?: boolean; ts?: string; key?: CryptoKey; headers?: Record<string, string> } = {},
  ) => {
    const ts = opts.ts ?? String(Math.floor(Date.now() / 1000));
    const headers: Record<string, string> = { 'content-type': 'application/json', 'telnyx-timestamp': ts };
    if (opts.sign !== false) headers['telnyx-signature-ed25519'] = await signed(ts, body, opts.key);
    return app.request('/api/sms/telnyx', { method: 'POST', body, headers: { ...headers, ...opts.headers } }, env);
  };

  const notes = () => listNotes(db);
  const log = async () =>
    (await db.prepare('SELECT sender, outcome, detail FROM sms_log ORDER BY id').all<Record<string, unknown>>()).results;
  const smsEvents = async () => (await db.prepare('SELECT event_id FROM sms_events').all()).results;
  return { db, send, notes, log, smsEvents };
}

/**
 * Makes the next `count` batches on `db` wait until all of them have been asked for, so that many
 * requests at once all pass their checks before any of them writes.
 */
function holdBatches(db: D1Database, count: number): void {
  const batch = db.batch.bind(db);
  const waiting: (() => void)[] = [];
  db.batch = async (statements) => {
    await new Promise<void>((resolve) => {
      waiting.push(resolve);
      if (waiting.length === count) for (const release of waiting) release();
    });
    return batch(statements);
  };
}

/** A 200 with an empty body: how every drop after the signature check is answered. */
async function expectQuiet200(res: Response) {
  expect(res.status).toBe(200);
  expect(await res.text()).toBe('');
}

describe('POST /api/sms/telnyx', () => {
  it('answers 404, and writes nothing, when no TELNYX_PUBLIC_KEY is set', async () => {
    const { send, notes, log } = await setup({ publicKey: false });
    const res = await send(event());
    expect(res.status).toBe(404);
    expect(await notes()).toEqual([]);
    expect(await log()).toEqual([]);
  });

  it('turns a signed text from a listed sender into a note that expires in a week', async () => {
    const { db, send, notes, log } = await setup();
    await expectQuiet200(await send(event({ text: 'buy milk ' })));

    const [note, ...rest] = await notes();
    expect(rest).toEqual([]);
    expect(note).toMatchObject({ text: 'buy milk', author: 'Alex', dismissedAt: null });
    expect(Date.parse(note!.expiresAt!) - Date.parse(note!.createdAt)).toBe(168 * HOUR_MS);
    expect(Math.abs(Date.parse(note!.createdAt) - Date.now())).toBeLessThan(60_000);
    expect(await getNotesRev(db)).toBe(1);
    expect(await log()).toEqual([{ sender: 'Alex', outcome: 'accepted', detail: null }]);
  });

  it('makes one note of an event delivered again, even after that note is dismissed', async () => {
    const { db, send, notes } = await setup();
    const body = event({ id: 'evt-retried' });
    await expectQuiet200(await send(body));
    await expectQuiet200(await send(body));
    expect(await notes()).toHaveLength(1);

    await db.prepare('UPDATE notes SET dismissed_at = ?').bind(new Date().toISOString()).run();
    await expectQuiet200(await send(body));
    expect(await notes()).toHaveLength(1);
  });

  it('makes one note of two deliveries of an event that arrive at once', async () => {
    const { db, send, notes, log } = await setup();
    holdBatches(db, 2);
    const body = event({ id: 'evt-twice' });
    const answers = await Promise.all([send(body), send(body)]);
    for (const res of answers) await expectQuiet200(res);
    expect(await notes()).toHaveLength(1);
    expect(await log()).toEqual([{ sender: 'Alex', outcome: 'accepted', detail: null }]);
  });

  it('answers 401 with an empty body, and records nothing, for a request that fails the signature or size check', async () => {
    const { send, notes, log, smsEvents } = await setup();
    const other = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
    const now = Math.floor(Date.now() / 1000);
    const big = JSON.stringify({ data: { id: 'evt-big', event_type: 'message.received', padding: 'x'.repeat(64 * 1024) } });
    const attempts: [string, Response][] = [
      ['signed by another key', await send(event(), { key: other.privateKey })],
      ['a garbled signature', await send(event(), { headers: { 'telnyx-signature-ed25519': 'AAAA' } })],
      ['no signature header', await send(event(), { sign: false })],
      ['no timestamp header', await send(event(), { headers: { 'telnyx-timestamp': '' } })],
      ['signed 301 s ago', await send(event(), { ts: String(now - 301) })],
      ['a body over 64 KB', await send(big)],
      ['a Content-Length over 64 KB', await send(event(), { headers: { 'content-length': String(64 * 1024 + 1) } })],
    ];
    for (const [name, res] of attempts) {
      expect(res.status, name).toBe(401);
      expect(await res.text(), name).toBe('');
    }
    expect(await notes()).toEqual([]);
    expect(await smsEvents()).toEqual([]);
    expect(await log()).toEqual([]);
  });

  it('accepts a body of exactly 64 KB', async () => {
    const { send, notes } = await setup();
    const base = event({ text: 'buy milk' });
    const body = `${base}${' '.repeat(64 * 1024 - base.length)}`;
    await expectQuiet200(await send(body));
    expect(await notes()).toHaveLength(1);
  });

  it('drops a text to another number', async () => {
    const { send, notes, log } = await setup();
    await expectQuiet200(await send(event({ to: '+15550100098', text: 'secret plans' })));
    expect(await notes()).toEqual([]);
    expect(await log()).toEqual([{ sender: '…01', outcome: 'dropped', detail: 'wrong recipient' }]);
  });

  it('drops a text from a number not on the list, and never logs its text or whole number', async () => {
    const { db, send, notes, log } = await setup();
    await expectQuiet200(await send(event({ from: STRANGER, text: 'secret plans' })));
    expect(await notes()).toEqual([]);
    expect(await log()).toEqual([{ sender: '…03', outcome: 'dropped', detail: 'unknown sender' }]);
    const everything = JSON.stringify((await db.prepare('SELECT * FROM sms_log').all()).results);
    expect(everything).not.toContain('secret');
    expect(everything).not.toContain('5550100003');
  });

  it('ignores any event but message.received, with no log row', async () => {
    const { send, notes, log } = await setup();
    await expectQuiet200(await send(event({ type: 'message.sent' })));
    expect(await notes()).toEqual([]);
    expect(await log()).toEqual([]);
  });

  it('ignores a signed body that is not an inbound message', async () => {
    const { send, notes, log } = await setup();
    await expectQuiet200(await send('{"data":'));
    await expectQuiet200(await send('{"data":{"id":"evt-x","event_type":"message.received"}}'));
    expect(await notes()).toEqual([]);
    expect(await log()).toEqual([]);
  });

  it('drops a text with nothing but whitespace, or with no text at all', async () => {
    const { send, notes, log } = await setup();
    await expectQuiet200(await send(event({ text: '   ' })));
    const mediaOnly = JSON.parse(event()) as { data: { payload: Record<string, unknown> } };
    delete mediaOnly.data.payload.text;
    await expectQuiet200(await send(JSON.stringify(mediaOnly)));
    expect(await notes()).toEqual([]);
    expect(await log()).toEqual([
      { sender: 'Alex', outcome: 'dropped', detail: 'empty' },
      { sender: 'Alex', outcome: 'dropped', detail: 'empty' },
    ]);
  });

  it('cuts a long text at a word boundary to 140 characters, "…" included, never splitting a character', async () => {
    const { send, notes } = await setup();
    await expectQuiet200(await send(event({ text: 'word '.repeat(30) })));
    const [cut] = await notes();
    expect([...cut!.text].length).toBeLessThanOrEqual(140);
    expect(cut!.text).toMatch(/^(word )*word…$/);

    await expectQuiet200(await send(event({ text: `${'a'.repeat(139)}😀😀` })));
    const emoji = (await notes()).find((note) => note.text.startsWith('a'))!;
    expect([...emoji.text].length).toBeLessThanOrEqual(140);
    expect(emoji.text.endsWith('…')).toBe(true);
    expect(emoji.text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    expect(emoji.text).not.toMatch(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
  });

  it('keeps a text of exactly 140 characters whole', async () => {
    const { send, notes } = await setup();
    const text = `${'b'.repeat(138)}😀😀`;
    await expectQuiet200(await send(event({ text })));
    expect((await notes())[0]!.text).toBe(text);
  });

  it('takes at most 30 notes an hour from one sender, and still takes the others\'', async () => {
    const { send, notes, log } = await setup();
    for (let i = 0; i < 31; i++) await expectQuiet200(await send(event({ text: `note ${i}` })));
    expect(await notes()).toHaveLength(30);
    expect((await notes()).some((note) => note.text === 'note 30')).toBe(false);
    expect((await log()).at(-1)).toEqual({ sender: 'Alex', outcome: 'dropped', detail: 'rate limited' });

    await expectQuiet200(await send(event({ from: SAM, text: 'from Sam' })));
    expect((await notes()).some((note) => note.text === 'from Sam' && note.author === 'Sam')).toBe(true);
  });

  it('holds the limit when texts from one sender arrive at once', async () => {
    const { db, send, notes } = await setup();
    const recent = new Date(Date.now() - 60_000).toISOString();
    for (let i = 0; i < 29; i++) {
      await db.prepare("INSERT INTO sms_log (at, sender, outcome) VALUES (?, 'Alex', 'accepted')").bind(recent).run();
    }
    holdBatches(db, 2);
    const answers = await Promise.all([send(event({ text: 'one' })), send(event({ text: 'two' }))]);
    for (const res of answers) await expectQuiet200(res);
    expect(await notes()).toHaveLength(1);
  });

  it('counts only the last hour toward the limit', async () => {
    const { db, send, notes } = await setup();
    const stale = new Date(Date.now() - HOUR_MS - 1000).toISOString();
    for (let i = 0; i < 30; i++) {
      await db.prepare("INSERT INTO sms_log (at, sender, outcome) VALUES (?, 'Alex', 'accepted')").bind(stale).run();
    }
    await expectQuiet200(await send(event()));
    expect(await notes()).toHaveLength(1);
  });

  it('trims the text and collapses each run of whitespace to one space', async () => {
    const { send, notes } = await setup();
    await expectQuiet200(await send(event({ text: '\n\n  call   the\tplumber ' })));
    expect((await notes())[0]!.text).toBe('call the plumber');
  });

  it('matches a sender whose number arrives in another form, and uses the trimmed name', async () => {
    const { db, send, notes } = await setup();
    await setSetting(db, 'smsSenders', [{ phone: ALEX, name: ' Alex ' }]);
    await expectQuiet200(await send(event({ from: '15550100001' })));
    expect((await notes())[0]!.author).toBe('Alex');
  });
});
