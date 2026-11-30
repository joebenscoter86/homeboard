// Notes by text message. An adult texts the household's Telnyx number, Telnyx posts a signed webhook
// here, and the text becomes a note on the fridge. The route is public (Telnyx cannot log in), so the
// guard runs in this order and fails closed:
//   1. the feature is on (`TELNYX_PUBLIC_KEY` is set), else 404;
//   2. the body is at most 64 KB, by Content-Length and by what arrives, and is read once;
//   3. the Ed25519 signature over `${timestamp}|${rawBody}` holds and the timestamp is within 300 s;
//   4. the event is `message.received`;
//   5. it was sent to this deploy's number (`settings.smsNumber`);
//   6. its sender is on `settings.smsSenders`;
//   7. its event id has not been handled before (Telnyx retries);
//   8. the text, trimmed and with whitespace collapsed, is not empty (it is cut to 140 characters);
//   9. the sender is under 30 accepted notes in the last hour;
//  10. the note is written, with the sender's name as author, expiring in 168 h.
// Steps 1–3 answer 404 or 401 with an empty body, and record nothing. Every later drop answers 200
// with an empty body, so a stranger learns nothing; steps 5, 6, 8 and 9 log the drop in `sms_log`
// with the sender masked to the last two digits of the number (or the sender's name once known), and
// never the text.
import type { Context } from 'hono';
import { Hono } from 'hono';
import { notesRevBump } from '../db/repos';
import { getSettings } from '../db/settings';
import type { AppEnv } from '../env';
import { maskPhone, normalizePhone } from '../shared/phone';
import { parseInbound, verifyTelnyxSignature } from '../sms/telnyx';

const MAX_BODY_BYTES = 64 * 1024;
const MAX_NOTE_LENGTH = 140;
const NOTE_LIFETIME_MS = 168 * 3_600_000;
const RATE_LIMIT = 30;
const RATE_WINDOW_MS = 3_600_000;

type Drop = 'wrong recipient' | 'unknown sender' | 'empty' | 'rate limited';

export const smsRoutes = new Hono<AppEnv>();

/** An empty answer: Telnyx needs only the status, and a stranger gets nothing to read. */
const quiet = (c: Context<AppEnv>, status: 200 | 401 | 404) => c.body(null, status);

/**
 * The body as UTF-8 text, or null when it is over `max` bytes or not valid UTF-8. It stops reading
 * at the cap, so a large body is never held in memory.
 */
async function readCapped(body: ReadableStream<Uint8Array> | null, max: number): Promise<string | null> {
  if (body === null) return '';
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    // A byte-order mark is kept, not stripped, so the text encodes back to exactly the bytes signed.
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** False when the request declares a body over the cap, or a Content-Length that is not a number. */
function declaredSizeOk(header: string | undefined): boolean {
  return header === undefined || (/^\d{1,15}$/.test(header) && Number(header) <= MAX_BODY_BYTES);
}

/**
 * The text trimmed, with each run of whitespace made one space. Over 140 characters (code points), it
 * is cut at the last space that leaves room for "…", or at 139 characters when there is none.
 */
function noteText(raw: string): string {
  const text = raw.replace(/\s+/g, ' ').trim();
  const chars = [...text];
  if (chars.length <= MAX_NOTE_LENGTH) return text;
  const head = chars.slice(0, MAX_NOTE_LENGTH - 1);
  // A space right after the head means the head already ends on a word.
  const space = chars[head.length] === ' ' ? head.length : head.lastIndexOf(' ');
  return `${(space > 0 ? head.slice(0, space) : head).join('').trimEnd()}…`;
}

/** Logs a dropped text. `sender` is the sender's name or a masked number, never a whole number. */
async function logDrop(db: D1Database, at: string, sender: string | null, detail: Drop): Promise<void> {
  await db
    .prepare("INSERT INTO sms_log (at, sender, outcome, detail) VALUES (?, ?, 'dropped', ?)")
    .bind(at, sender, detail)
    .run();
}

/** The rate-limit test, shared by the count and the write batch so the two cannot drift. Binds: sender, since. */
const ACCEPTED_SINCE = "sender = ? AND outcome = 'accepted' AND at > ?";

/** Notes accepted from `name` since `since` (an ISO time), read from the log. */
async function acceptedSince(db: D1Database, name: string, since: string): Promise<number> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS n FROM sms_log WHERE ${ACCEPTED_SINCE}`)
    .bind(name, since)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

const alreadyHandled = async (db: D1Database, eventId: string): Promise<boolean> =>
  (await db.prepare('SELECT 1 FROM sms_events WHERE event_id = ?').bind(eventId).first()) !== null;

/**
 * Writes the note, its log row, the event id and the notes revision in one batch, which D1 runs as a
 * transaction. The note and the log row are written only while the event id is new and the sender is
 * under the limit, tested inside the batch, so two deliveries of one event make one note and two
 * texts at once cannot pass the limit together. (A delivery that loses either race leaves no note
 * and no log row, and still bumps the revision, which only makes the fridge look once more.)
 */
async function writeNote(
  db: D1Database,
  note: { eventId: string; text: string; author: string; now: number },
): Promise<void> {
  const createdAt = new Date(note.now).toISOString();
  const expiresAt = new Date(note.now + NOTE_LIFETIME_MS).toISOString();
  const since = new Date(note.now - RATE_WINDOW_MS).toISOString();
  const allowed = `NOT EXISTS (SELECT 1 FROM sms_events WHERE event_id = ?)
    AND (SELECT COUNT(*) FROM sms_log WHERE ${ACCEPTED_SINCE}) < ?`;
  const allowedParams = [note.eventId, note.author, since, RATE_LIMIT];
  await db.batch([
    db
      .prepare(`INSERT INTO notes (id, text, author, created_at, expires_at) SELECT ?, ?, ?, ?, ? WHERE ${allowed}`)
      .bind(crypto.randomUUID(), note.text, note.author, createdAt, expiresAt, ...allowedParams),
    db
      .prepare(`INSERT INTO sms_log (at, sender, outcome) SELECT ?, ?, 'accepted' WHERE ${allowed}`)
      .bind(createdAt, note.author, ...allowedParams),
    db.prepare('INSERT OR IGNORE INTO sms_events (event_id, at) VALUES (?, ?)').bind(note.eventId, createdAt),
    notesRevBump(db),
  ]);
}

smsRoutes.post('/telnyx', async (c) => {
  // 1. Feature on?
  const publicKeyB64 = c.env.TELNYX_PUBLIC_KEY;
  if (!publicKeyB64) return quiet(c, 404);

  // 2. Body size, then the body itself, read once.
  if (!declaredSizeOk(c.req.header('content-length'))) return quiet(c, 401);
  const rawBody = await readCapped(c.req.raw.body, MAX_BODY_BYTES);
  if (rawBody === null) return quiet(c, 401);

  // 3. Signature, over the exact text received.
  const now = Date.now();
  const verified = await verifyTelnyxSignature({
    publicKeyB64,
    signatureB64: c.req.header('telnyx-signature-ed25519') ?? '',
    timestamp: c.req.header('telnyx-timestamp') ?? '',
    rawBody,
    nowMs: now,
  });
  if (!verified) return quiet(c, 401);

  // 4. Event type. Telnyx signed whatever this is, so anything but an inbound message is just ignored.
  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return quiet(c, 200);
  }
  const inbound = parseInbound(body);
  if (inbound === null || inbound.eventType !== 'message.received') return quiet(c, 200);

  const db = c.env.DB;
  const at = new Date(now).toISOString();
  const from = normalizePhone(inbound.from);
  const maskedFrom = from === null ? null : maskPhone(from);
  const { smsNumber, smsSenders } = await getSettings(db);

  // 5. Recipient. With no number set, texting is off and nothing is to this deploy.
  if (smsNumber === null || normalizePhone(inbound.to) !== smsNumber) {
    await logDrop(db, at, maskedFrom, 'wrong recipient');
    return quiet(c, 200);
  }

  // 6. Sender.
  const sender = from === null ? undefined : smsSenders.find((s) => s.phone === from);
  if (sender === undefined) {
    await logDrop(db, at, maskedFrom, 'unknown sender');
    return quiet(c, 200);
  }
  const author = sender.name.trim();

  // 7. Dedupe. Checked again inside the write (see writeNote); this spares a retry the work below.
  if (await alreadyHandled(db, inbound.eventId)) return quiet(c, 200);

  // 8. Text.
  const text = noteText(inbound.text);
  if (text === '') {
    await logDrop(db, at, author, 'empty');
    return quiet(c, 200);
  }

  // 9. Rate limit, counted from the log.
  if ((await acceptedSince(db, author, new Date(now - RATE_WINDOW_MS).toISOString())) >= RATE_LIMIT) {
    await logDrop(db, at, author, 'rate limited');
    return quiet(c, 200);
  }

  // 10. Write the note, and answer.
  await writeNote(db, { eventId: inbound.eventId, text, author, now });
  return quiet(c, 200);
});
