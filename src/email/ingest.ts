// Photos by email. Email Routing hands each message to the Worker's `email` handler (worker.ts),
// which passes it here. Mail from strangers must never reach the fridge, and the Worker cannot see
// whether a message passed SPF or DKIM (docs/research/08-plan-facts.md §2), so a message is accepted
// only when both of these hold:
//   1. it was delivered to the secret recipient address (`settings.photoAddress`);
//   2. its envelope sender is on the allowlist (`settings.photoSenders`).
// Both are read from the SMTP envelope (`message.to`, `message.from`), never from the From and To
// headers inside the message, which anyone can write. Every refusal gets the same reply, so the
// reply tells a stranger nothing.
//
// The envelope sender alone does not prove who sent a message: SPF checks that address, DMARC checks
// the header From, and Email Routing lets through any message with a valid DKIM signature, so a
// sender who signs with their own domain can name an allowed address in MAIL FROM and another in
// the header. So once the message is parsed, its header From must also be that same allowed address.
// That only adds a requirement (a header is never what grants access), and it brings the allowed
// sender's DMARC policy into play, since the header From is what DMARC protects. DMARC needs one clean
// From domain to judge, so the header must be exactly one From holding exactly one plain mailbox:
// parsers read only the first address of the first From, which would let a second one ride along.
//
// An accepted message is parsed, and each image attachment is resized by the Images binding to a JPEG
// within 1280×800 and stored like an uploaded photo (routes/photos.ts), with `source` 'email'.
import PostalMime, { addressParser, type Attachment, type Email } from 'postal-mime';
import { getSettings, MAILBOX } from '../db/settings';
import { checkPhoto } from '../photos/jpeg';
import { shortName, storePhoto } from '../photos/store';

/** What Email Routing delivers at most (docs/research/08-plan-facts.md §2). A larger message is refused unread. */
const MAX_MESSAGE_BYTES = 25 * 1024 * 1024;
/** The Images binding takes at most 20 MB of input. Read as decimal megabytes, the stricter reading. */
const MAX_ATTACHMENT_BYTES = 20_000_000;
/** Images taken from one message; a phone sends a handful, and each one is a transformation of the monthly 5,000. */
export const MAX_IMAGES_PER_MESSAGE = 10;
const MAX_ADDRESS_LENGTH = 254;
/** The Images binding's error when the free allowance of unique transformations for the month is used up. */
const QUOTA_ERROR_CODE = 9422;

/** What a refused sender is told, whatever the reason. */
const REFUSAL = 'Not accepted';

const FRAME_SIZE = { width: 1280, height: 800, fit: 'scale-down' } as const;

/**
 * The format asked of the Images binding. RISK: Cloudflare documents its `jpeg` output as interlaced
 * (progressive), and the binding's types offer no other JPEG, yet the frame can only take baseline
 * JPEGs (PRD §7.3). If the binding does return progressive files, `resize` refuses every one with
 * `unusable output: progressive JPEG` and nothing reaches the fridge; that is the safe failure, and
 * the phone page's log shows it. The Step 4 smoke test (`wrangler dev --remote`) decides what to do:
 * if that is what happens, try `'baseline-jpeg'` here (the URL-transform name for a baseline file;
 * the typed `format` has no such value, so it needs a cast, and `info()` must still report
 * `image/jpeg`), or else relax the baseline rule for emailed photos. Do not change it unseen.
 */
const OUTPUT_FORMAT: ImageOutputOptions['format'] = 'image/jpeg';
const FRAME_OUTPUT = { format: OUTPUT_FORMAT, quality: 82 } as const;

/** The part of Cloudflare's `ForwardableEmailMessage` that ingest uses. */
export interface IngestMessage {
  /** The envelope sender (MAIL FROM). */
  from: string;
  /** The envelope recipient (RCPT TO). */
  to: string;
  raw: ReadableStream<Uint8Array>;
  rawSize: number;
  setReject(reason: string): void;
}

export interface IngestDeps {
  db: D1Database;
  photos: R2Bucket;
  /** Absent when the Worker has no `images` binding; image attachments are then skipped, not stored. */
  images?: ImagesBinding;
  /** The clock, in epoch milliseconds. */
  now: number;
}

export interface IngestResult {
  added: number;
  /** Attachments that were not added, each with the short fixed reason also written to the log. */
  skipped: { name: string; reason: string }[];
}

type Outcome = 'accepted' | 'skipped' | 'rejected';

/**
 * The one plain address in an envelope or header value, lowercased: `Alex <A@B.com>` and `<a@b.com>`
 * both give `a@b.com`. Null for anything that is not exactly one address (a bounce's empty sender,
 * a list, text after the brackets).
 */
export function bareAddress(value: string): string | null {
  const angled = /<([^<>]*)>\s*$/.exec(value);
  const address = (angled ? angled[1]! : value).trim().toLowerCase();
  return address.length <= MAX_ADDRESS_LENGTH && MAILBOX.test(address) ? address : null;
}

/**
 * The address of the message's header From, bare and lowercased, or null unless that header is
 * exactly one plain mailbox. Refused (null) are:
 * - no From header, or more than one: `parsed.from` would be only the first of them;
 * - a value that is not exactly one mailbox: a list, a group, a name with no address;
 * - a display name that contains an `@`: it is how a second address rides along (`"pat@x.example"
 *   <alex@example.com>`, `alex@example.com pat@x.example`, a comment), and it can mislead a reader.
 */
function headerFromAddress(parsed: Email): string | null {
  // postal-mime keeps any spaces before the colon in the key, so `From :` arrives as "from ".
  const headers = parsed.headers.filter((header) => header.key.trim() === 'from');
  if (headers.length !== 1) return null;
  const mailboxes = addressParser(headers[0]!.value);
  const only = mailboxes.length === 1 ? mailboxes[0]! : null;
  if (only === null || only.address === undefined || only.name.includes('@')) return null;
  return bareAddress(only.address);
}

/** `@example.com` for `a@example.com`: enough to see where a refused message came from, not who sent it. */
const domainOnly = (address: string | null): string | null =>
  address === null ? null : `@${address.slice(address.lastIndexOf('@') + 1)}`;

const streamOf = (bytes: Uint8Array): ReadableStream<Uint8Array> =>
  new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });

function bytesOf(content: Attachment['content']): Uint8Array {
  if (typeof content === 'string') return new TextEncoder().encode(content); // only with a string `attachmentEncoding`, which is not asked for
  return content instanceof Uint8Array ? content : new Uint8Array(content);
}

const errorCode = (err: unknown): unknown => (typeof err === 'object' && err !== null && 'code' in err ? err.code : undefined);

/**
 * Appends one row to the log the phone page shows. Best effort: a lost row must not turn a stored
 * photo, or a refusal, into an error. Only an error's name is logged; its message could quote a row.
 */
async function logOutcome(db: D1Database, at: string, sender: string | null, outcome: Outcome, detail: string | null): Promise<void> {
  try {
    await db
      .prepare('INSERT INTO photo_ingest_log (at, source, sender, outcome, detail) VALUES (?, ?, ?, ?, ?)')
      .bind(at, 'email', sender, outcome, detail)
      .run();
  } catch (err) {
    console.error('Photo ingest log failed:', err instanceof Error ? err.name : 'unknown error');
  }
}

type Resized = { ok: true; bytes: Uint8Array; width: number; height: number } | { ok: false; reason: string };

/**
 * `input` through the Images binding: scaled down to fit 1280×800 (never up), turned upright by its
 * EXIF rotation, and re-encoded as a JPEG. Nothing the binding returns is trusted: the result must be
 * a baseline JPEG within 1280×800 by its own bytes (the check for uploads) and by what `info()` says
 * about it, and the two must agree. The reasons are fixed strings, never the binding's own message.
 */
async function resize(images: ImagesBinding, input: Uint8Array): Promise<Resized> {
  let bytes: Uint8Array;
  try {
    const result = await images.input(streamOf(input)).transform(FRAME_SIZE).output(FRAME_OUTPUT);
    bytes = new Uint8Array(await result.response().arrayBuffer());
  } catch (err) {
    return { ok: false, reason: errorCode(err) === QUOTA_ERROR_CODE ? 'transform quota' : 'transform failed' };
  }

  const unusable = (why: string): Resized => ({ ok: false, reason: `unusable output: ${why}` });
  const check = checkPhoto(bytes);
  if (!check.ok) return unusable(check.reason);
  let info: ImageInfoResponse;
  try {
    info = await images.info(streamOf(bytes));
  } catch {
    return unusable('not readable');
  }
  if (info.format !== 'image/jpeg' || !('width' in info)) return unusable('not a JPEG');
  if (info.width !== check.width || info.height !== check.height) return unusable('size mismatch');
  return { ok: true, bytes, width: check.width, height: check.height };
}

/**
 * Refuses the message (with `setReject`) unless it is for the secret address, from an allowed sender
 * (as the envelope and the header From both say) and within the size limit; otherwise adds its image
 * attachments and logs what became of each.
 *
 * The log (shown on the phone page) never holds a message body, a subject or the recipient address.
 * For a sender who is on the allowlist it holds their address; for anyone else (and for a header From
 * that differs from the envelope) only the domain, so it cannot grow into a list of spam addresses.
 *
 * Throws when the bucket or the database fails, rather than reporting as handled a message that was
 * not. Photos already stored from that message stay, and are in the log.
 */
export async function ingestEmail(message: IngestMessage, deps: IngestDeps): Promise<IngestResult> {
  const at = new Date(deps.now).toISOString();
  const settings = await getSettings(deps.db);

  const from = bareAddress(message.from);
  const to = bareAddress(message.to);
  const secret = settings.photoAddress === null ? null : bareAddress(settings.photoAddress);
  const sender = from !== null && settings.photoSenders.some((entry) => entry.trim().toLowerCase() === from) ? from : null;

  const refuse = async (detail: string, logSender = sender ?? domainOnly(from)): Promise<IngestResult> => {
    message.setReject(REFUSAL);
    await logOutcome(deps.db, at, logSender, 'rejected', detail);
    return { added: 0, skipped: [] };
  };

  if (secret === null) return refuse('photo address not set');
  if (to !== secret) return refuse('wrong recipient');
  if (sender === null) return refuse('sender not allowed');
  // `!(<=)` rather than `>`, so a size that is not a number is refused too.
  if (!(message.rawSize <= MAX_MESSAGE_BYTES)) return refuse('message too large');

  let parsed: Email;
  try {
    parsed = await PostalMime.parse(message.raw);
  } catch {
    return refuse('unreadable message');
  }

  // The header From must be the allowed envelope sender (see the top of this file). Anything else is
  // refused: another address, none, several, or a malformed header. The header is the sender's own
  // word, so the log keeps only its domain (or nothing when it has no single address), and not the
  // allowed address it was passed off as.
  const headerFrom = headerFromAddress(parsed);
  if (headerFrom !== sender) return refuse('sender mismatch', domainOnly(headerFrom));

  let added = 0;
  let images = 0;
  const skipped: IngestResult['skipped'] = [];
  const skip = async (name: string, reason: string): Promise<void> => {
    skipped.push({ name, reason });
    await logOutcome(deps.db, at, sender, 'skipped', name ? `${reason} (${name})` : reason);
  };

  for (const attachment of parsed.attachments) {
    const name = shortName(attachment.filename);
    if (!attachment.mimeType.startsWith('image/')) {
      await skip(name, 'not an image');
      continue;
    }
    if (images >= MAX_IMAGES_PER_MESSAGE) {
      await skip(name, 'too many images');
      continue;
    }
    images++;
    const content = bytesOf(attachment.content);
    if (content.byteLength > MAX_ATTACHMENT_BYTES) {
      await skip(name, 'too large');
      continue;
    }
    if (!deps.images) {
      await skip(name, 'images binding missing');
      continue;
    }
    const resized = await resize(deps.images, content);
    if (!resized.ok) {
      await skip(name, resized.reason);
      continue;
    }
    await storePhoto(deps.db, deps.photos, resized, { source: 'email', sender, at });
    added++;
    await logOutcome(deps.db, at, sender, 'accepted', null);
  }

  if (parsed.attachments.length === 0) await logOutcome(deps.db, at, sender, 'skipped', 'no attachments');
  return { added, skipped };
}
