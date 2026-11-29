import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fromDb, type PhotoIngestLogRow, type PhotoRow } from '../src/db/rows';
import { setSetting } from '../src/db/settings';
import { ingestEmail, MAX_IMAGES_PER_MESSAGE } from '../src/email/ingest';
import { checkPhoto } from '../src/photos/jpeg';
import { buildPlaylist } from '../src/photos/playlist';
import worker from '../src/worker';
import { makeD1 } from './helpers/d1';
import { imagesError, makeImages } from './helpers/images';
import { fixture, padTo, withFrame } from './helpers/jpeg';
import { makeR2 } from './helpers/r2';

// 2026-10-22 14:10 in Los Angeles (PDT).
const T0 = Date.UTC(2026, 9, 22, 21, 10);
const MiB = 1024 * 1024;
const SECRET = 'fridge-k3x9q2m7ab@example.com';
const ALEX = 'alex@example.com';
const STRANGER = 'stranger@example.net';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// The payload of fixtures/email/allowed-heic.eml.
const HEIC = new Uint8Array(Buffer.from('AAAAGGZ0eXBoZWljAAAAAG1pZjFoZWljc3ludGhldGljLWhlaWMtcGF5bG9hZC1mb3ItdGVzdHMtb25seQ==', 'base64'));

const eml = (name: string): Uint8Array<ArrayBuffer> => new Uint8Array(readFileSync(new URL(`./fixtures/email/${name}`, import.meta.url)));
const encode = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text);

interface Attachment {
  mime: string;
  name?: string;
  bytes: Uint8Array;
}

/** A header line written as it is, so a test can spell the From key another way (`From :`). */
interface RawHeader {
  line: string;
}

/**
 * A multipart message holding these attachments, as bytes. They go in raw (`Content-Transfer-Encoding:
 * binary`), so a 21 MB one is a 21 MB message rather than a 28 MB base64 one. Each string in `from` is
 * the value of a `From:` header.
 */
function mimeOf(
  attachments: Attachment[],
  from: string | (string | RawHeader)[] | null = `Alex Example <${ALEX}>`,
): Uint8Array<ArrayBuffer> {
  const boundary = 'BOUNDARY-synthetic';
  const fromHeaders = [from ?? []].flat().map((h) => (typeof h === 'string' ? `From: ${h}\n` : `${h.line}\n`)).join('');
  const chunks: Uint8Array[] = [
    encode(`${fromHeaders}To: <${SECRET}>\nSubject: Subject line that must not be logged\nMIME-Version: 1.0\nContent-Type: multipart/mixed; boundary="${boundary}"\n\n`),
    encode(`--${boundary}\nContent-Type: text/plain; charset=utf-8\n\nBody text that must not be logged.\n`),
  ];
  for (const { mime, name, bytes } of attachments) {
    const file = name ? `; name="${name}"\nContent-Disposition: attachment; filename="${name}"` : '';
    chunks.push(encode(`--${boundary}\nContent-Type: ${mime}${file}\nContent-Transfer-Encoding: binary\n\n`), bytes, encode('\n'));
  }
  chunks.push(encode(`--${boundary}--\n`));
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

const JPEG: Attachment = { mime: 'image/jpeg', name: 'park.jpg', bytes: fixture('portrait-600x800.jpg') };

/** A fresh database, bucket and fake Images binding, with the secret address and Alex on the allowlist. */
async function setup(settings: { photoAddress?: string | null; photoSenders?: string[] } = {}) {
  const db = makeD1();
  const r2 = makeR2();
  const images = makeImages();
  const photoAddress = 'photoAddress' in settings ? settings.photoAddress : SECRET;
  if (photoAddress !== null && photoAddress !== undefined) await setSetting(db, 'photoAddress', photoAddress);
  await setSetting(db, 'photoSenders', settings.photoSenders ?? [ALEX]);

  /** Delivers `raw` as a message from `from` to `to` (the envelope), and reports what the Worker did with it. */
  async function deliver(raw: Uint8Array, over: { from?: string; to?: string; rawSize?: number; withImages?: boolean; db?: D1Database } = {}) {
    const rejections: string[] = [];
    let sent = false;
    // A pull source with no buffer: nothing is read until the parser asks, so `read` says whether it did.
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (sent) controller.close();
          else controller.enqueue(raw);
          sent = true;
        },
      },
      { highWaterMark: 0 },
    );
    const message = {
      from: over.from ?? ALEX,
      to: over.to ?? SECRET,
      raw: stream,
      rawSize: over.rawSize ?? raw.byteLength,
      setReject: (reason: string) => void rejections.push(reason),
    };
    const result = await ingestEmail(message, {
      db: over.db ?? db,
      photos: r2.bucket,
      images: over.withImages === false ? undefined : images.binding,
      now: T0,
    });
    return { result, rejections, read: sent };
  }

  const photos = async (): Promise<PhotoRow[]> => {
    const { results } = await db.prepare('SELECT * FROM photos ORDER BY added_at, id').all<Record<string, unknown>>();
    return results.map((raw) => fromDb<PhotoRow>(raw));
  };
  const log = async (): Promise<PhotoIngestLogRow[]> => {
    const { results } = await db.prepare('SELECT * FROM photo_ingest_log ORDER BY id').all<Record<string, unknown>>();
    return results.map((raw) => fromDb<PhotoIngestLogRow>(raw));
  };

  return { db, r2, images, deliver, photos, log };
}

beforeEach(() => {
  // Quiet: the code under test names an error and moves on, and the tests that provoke that need no console noise.
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ingestEmail', () => {
  it('allowed sender to the secret address adds a photo', async () => {
    const { deliver, images, r2, photos, log } = await setup();

    const { result, rejections } = await deliver(eml('allowed-jpeg.eml'));

    expect(result).toEqual({ added: 1, skipped: [] });
    expect(rejections).toEqual([]);

    // The picture in the bucket is what the Images binding made, not the attachment.
    expect(images.inputs).toHaveLength(1);
    expect(images.inputs[0]!.bytes).toEqual(fixture('portrait-600x800.jpg'));
    expect([...r2.objects.keys()]).toHaveLength(1);
    const [key, stored] = [...r2.objects.entries()][0]!;
    expect(key).toMatch(/^photos\/[0-9a-f-]{36}\.jpg$/);
    expect(stored.contentType).toBe('image/jpeg');
    expect(stored.bytes).toEqual(fixture('1280x800.jpg'));
    expect(checkPhoto(stored.bytes).ok).toBe(true);

    // The row: bare lowercased envelope sender, the size read from the picture, visible, dated by the clock.
    const rows = await photos();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual({
      id: key.slice('photos/'.length, -'.jpg'.length),
      r2Key: key,
      source: 'email',
      sender: ALEX,
      width: 1280,
      height: 800,
      bytes: stored.bytes.byteLength,
      addedAt: new Date(T0).toISOString(),
      hidden: 0,
    });
    expect(rows[0]!.id).toMatch(UUID);

    // The frame captions it with the part before the @.
    expect(buildPlaylist(rows, T0)[0]!.caption).toBe('alex');

    expect(await log()).toEqual([
      { id: 1, at: new Date(T0).toISOString(), source: 'email', sender: ALEX, outcome: 'accepted', detail: null },
    ]);
  });

  it('wrong recipient is rejected', async () => {
    const { deliver, images, r2, photos, log } = await setup();

    // The To header of this message names the secret address; the envelope recipient is another one, and wins.
    const { result, rejections, read } = await deliver(eml('wrong-recipient.eml'), { to: 'someone-else@example.com' });

    expect(result).toEqual({ added: 0, skipped: [] });
    expect(rejections).toEqual(['Not accepted']);
    expect(read).toBe(false);
    expect(images.inputs).toHaveLength(0);
    expect(r2.objects.size).toBe(0);
    expect(await photos()).toEqual([]);
    // Alex is an allowed sender, so the log may say who; it never says which address was tried.
    expect(await log()).toEqual([
      { id: 1, at: new Date(T0).toISOString(), source: 'email', sender: ALEX, outcome: 'rejected', detail: 'wrong recipient' },
    ]);
    expect(JSON.stringify(await log())).not.toContain('someone-else');
    expect(JSON.stringify(await log())).not.toContain('fridge-');
  });

  it('stranger is rejected and logged', async () => {
    const { deliver, images, r2, photos, log } = await setup();

    // The From header of this message claims Alex; the envelope sender is a stranger, and wins.
    const { result, rejections, read } = await deliver(eml('stranger.eml'), { from: STRANGER });

    expect(result).toEqual({ added: 0, skipped: [] });
    expect(rejections).toEqual(['Not accepted']);
    expect(read).toBe(false);
    expect(images.inputs).toHaveLength(0);
    expect(r2.objects.size).toBe(0);
    expect(await photos()).toEqual([]);
    expect(await log()).toEqual([
      { id: 1, at: new Date(T0).toISOString(), source: 'email', sender: '@example.net', outcome: 'rejected', detail: 'sender not allowed' },
    ]);
  });

  it('a stranger is never stored in the log in full', async () => {
    const { deliver, db } = await setup();

    await deliver(eml('stranger.eml'), { from: 'Pat Stranger <Pat.Stranger+spam@Example.NET>' });
    await deliver(eml('stranger.eml'), { from: STRANGER, to: 'other@example.com' });

    const { results } = await db.prepare('SELECT * FROM photo_ingest_log').all();
    expect(results).toHaveLength(2);
    const everything = JSON.stringify(results).toLowerCase();
    expect(everything).not.toContain('stranger');
    expect(everything).not.toContain('pat.');
    expect(results.map((row) => (row as { sender: string }).sender)).toEqual(['@example.net', '@example.net']);
  });

  it('oversize message is rejected', async () => {
    const { deliver, images, r2, log } = await setup();

    const { result, rejections, read } = await deliver(eml('allowed-jpeg.eml'), { rawSize: 25 * MiB + 1 });

    expect(result).toEqual({ added: 0, skipped: [] });
    expect(rejections).toEqual(['Not accepted']);
    expect(read).toBe(false);
    expect(images.inputs).toHaveLength(0);
    expect(r2.objects.size).toBe(0);
    expect(await log()).toMatchObject([{ sender: ALEX, outcome: 'rejected', detail: 'message too large' }]);
  });

  it('a message of exactly 25 MiB is accepted', async () => {
    const { deliver, r2 } = await setup();

    const { result, rejections } = await deliver(eml('allowed-jpeg.eml'), { rawSize: 25 * MiB });

    expect(rejections).toEqual([]);
    expect(result.added).toBe(1);
    expect(r2.objects.size).toBe(1);
  });

  it('21 MB attachment skipped with reason', async () => {
    const { deliver, images, r2, log } = await setup();
    const big = mimeOf([{ mime: 'image/jpeg', name: 'huge.jpg', bytes: new Uint8Array(21 * MiB) }]);
    expect(big.byteLength).toBeLessThan(25 * MiB); // under Email Routing's cap, so the message itself is fine

    const { result, rejections } = await deliver(big);

    expect(result).toEqual({ added: 0, skipped: [{ name: 'huge.jpg', reason: 'too large' }] });
    expect(rejections).toEqual([]);
    expect(images.inputs).toHaveLength(0);
    expect(r2.objects.size).toBe(0);
    expect(await log()).toEqual([
      { id: 1, at: new Date(T0).toISOString(), source: 'email', sender: ALEX, outcome: 'skipped', detail: 'too large (huge.jpg)' },
    ]);
  });

  it.each([
    ['exactly 20 MB goes to the binding', 20_000_000, 1],
    ['one byte over 20 MB is skipped', 20_000_001, 0],
  ])('an attachment of %s', async (_what, size, inputs) => {
    const { deliver, images } = await setup();

    await deliver(mimeOf([{ mime: 'image/jpeg', name: 'edge.jpg', bytes: new Uint8Array(size) }]));

    expect(images.inputs).toHaveLength(inputs);
  });

  it('9422 is logged as transform quota', async () => {
    const { deliver, images, r2, photos, log } = await setup();
    images.produce = () => {
      throw imagesError(9422, 'Account 0000 is over its monthly transformation limit');
    };

    const { result } = await deliver(eml('allowed-jpeg.eml'));

    expect(result).toEqual({ added: 0, skipped: [{ name: 'park.jpg', reason: 'transform quota' }] });
    expect(r2.objects.size).toBe(0);
    expect(await photos()).toEqual([]);
    expect(await log()).toEqual([
      { id: 1, at: new Date(T0).toISOString(), source: 'email', sender: ALEX, outcome: 'skipped', detail: 'transform quota (park.jpg)' },
    ]);
  });

  it('any other transform failure is logged as transform failed, without the error text', async () => {
    const { deliver, images, log } = await setup();
    images.produce = () => {
      throw imagesError(9412, 'secret-looking text from the binding');
    };

    const { result } = await deliver(eml('allowed-jpeg.eml'));

    expect(result.skipped).toEqual([{ name: 'park.jpg', reason: 'transform failed' }]);
    expect(JSON.stringify(await log())).not.toContain('secret-looking');
    expect(await log()).toMatchObject([{ outcome: 'skipped', detail: 'transform failed (park.jpg)' }]);
  });

  it('HEIC attachment is passed to the image binding as input', async () => {
    const { deliver, images, photos } = await setup();

    const { result } = await deliver(eml('allowed-heic.eml'));

    expect(result.added).toBe(1);
    expect(images.inputs).toEqual([{ isStream: true, bytes: HEIC }]);
    expect(images.transforms).toEqual([{ width: 1280, height: 800, fit: 'scale-down' }]);
    expect(images.outputs).toEqual([{ format: 'image/jpeg', quality: 82 }]);
    // What is stored is the binding's JPEG, whatever came in.
    expect(await photos()).toMatchObject([{ source: 'email', sender: ALEX, width: 1280, height: 800 }]);
  });

  it('photoAddress unset rejects everything', async () => {
    const { deliver, images, r2, log } = await setup({ photoAddress: null });

    const { result, rejections, read } = await deliver(eml('allowed-jpeg.eml'));

    expect(result).toEqual({ added: 0, skipped: [] });
    expect(rejections).toEqual(['Not accepted']);
    expect(read).toBe(false);
    expect(images.inputs).toHaveLength(0);
    expect(r2.objects.size).toBe(0);
    expect(await log()).toMatchObject([{ sender: ALEX, outcome: 'rejected', detail: 'photo address not set' }]);
  });

  it.each([
    ['a display name on the sender', { from: `Alex Example <${ALEX}>` }],
    ['capitals in the sender', { from: 'ALEX@Example.COM' }],
    ['angle brackets alone', { from: `<${ALEX}>` }],
    ['capitals in the recipient', { to: 'Fridge-K3X9Q2M7AB@Example.com' }],
    ['a display name on the recipient', { to: `Family Fridge <${SECRET}>` }],
  ])('%s still matches, and the bare lowercased sender is stored', async (_what, over) => {
    const { deliver, photos, log } = await setup();

    const { result, rejections } = await deliver(eml('allowed-jpeg.eml'), over);

    expect(rejections).toEqual([]);
    expect(result.added).toBe(1);
    expect(await photos()).toMatchObject([{ sender: ALEX }]);
    expect(await log()).toMatchObject([{ sender: ALEX, outcome: 'accepted' }]);
  });

  describe('the header From', () => {
    // The envelope sender is allowed in each of these; the From header inside the message is not the same address.
    it.each([
      ['another domain', 'Pat Forger <pat@attacker.example>', '@attacker.example'],
      ['another allowed address at the same domain', 'Sam Example <sam@example.com>', '@example.com'],
      ['no address, only a name', 'Alex Example', null],
      ['a group', 'Undisclosed recipients:;', null],
      ['no From header at all', null, null],
      // The shapes where the allowed address comes first and a second one rides along. postal-mime reads only the
      // first, so without the one-mailbox rule each of these would pass as Alex.
      ['two addresses in one header', 'alex@example.com, pat@attacker.example', null],
      ['two addresses, the second on a folded line', 'alex@example.com\n , pat@attacker.example', null],
      ['two From headers, the allowed one first', [`Alex Example <${ALEX}>`, 'Pat Forger <pat@attacker.example>'], null],
      ['two From headers, the allowed one second', ['Pat Forger <pat@attacker.example>', `Alex Example <${ALEX}>`], null],
      ['two From headers, both the allowed address', [`Alex Example <${ALEX}>`, `<${ALEX}>`], null],
      // postal-mime keeps the spaces before the colon in a header's key, so these are From headers too.
      ['a second From header spelled "From :"', [`Alex Example <${ALEX}>`, { line: 'From : pat@attacker.example' }], null],
      ['a second From header spelled "From<tab>:"', [`Alex Example <${ALEX}>`, { line: 'From\t: pat@attacker.example' }], null],
      ['two addresses with no comma between them', 'alex@example.com pat@attacker.example', null],
      ['an address followed by another in brackets', '<alex@example.com> pat@attacker.example', null],
      ['a display name that is another address', '"pat@attacker.example" <alex@example.com>', null],
      ['a display name that is another address, unquoted', 'pat@attacker.example <alex@example.com>', null],
      ['a display name that is another address, encoded', '=?utf-8?q?pat=40attacker.example?= <alex@example.com>', null],
      ['another address in a comment', 'alex@example.com (pat@attacker.example)', null],
      ['a group holding the allowed address', 'Family: alex@example.com;', null],
    ])('%s is refused, whatever the envelope says', async (_what, header, logged) => {
      const { deliver, images, r2, photos, log } = await setup({ photoSenders: [ALEX, 'sam@example.com'] });

      const { result, rejections } = await deliver(mimeOf([JPEG], header));

      expect(result).toEqual({ added: 0, skipped: [] });
      expect(rejections).toEqual(['Not accepted']);
      expect(images.inputs).toHaveLength(0);
      expect(r2.objects.size).toBe(0);
      expect(await photos()).toEqual([]);
      // Logged as a refusal, with only the domain of the address the header claimed.
      expect(await log()).toEqual([
        { id: 1, at: new Date(T0).toISOString(), source: 'email', sender: logged, outcome: 'rejected', detail: 'sender mismatch' },
      ]);
      expect(JSON.stringify(await log())).not.toContain('pat@');
    });

    it('is accepted with a display name and other capitals', async () => {
      const { deliver, photos, log } = await setup();

      const { result, rejections } = await deliver(mimeOf([JPEG], '"Alex, Example" <ALEX@Example.COM>'));

      expect(rejections).toEqual([]);
      expect(result.added).toBe(1);
      expect(await photos()).toMatchObject([{ sender: ALEX }]);
      expect(await log()).toMatchObject([{ sender: ALEX, outcome: 'accepted' }]);
    });

    it('is not what lets a message in: a matching header with a stranger on the envelope is still refused', async () => {
      const { deliver, r2 } = await setup();

      const { rejections } = await deliver(mimeOf([JPEG], `Alex Example <${ALEX}>`), { from: STRANGER });

      expect(rejections).toEqual(['Not accepted']);
      expect(r2.objects.size).toBe(0);
    });

    it('is looked at after the cheaper checks, so a wrong recipient is still logged as that', async () => {
      const { deliver, log } = await setup();

      await deliver(mimeOf([JPEG], 'Pat <pat@attacker.example>'), { to: 'other@example.com' });

      expect(await log()).toMatchObject([{ sender: ALEX, detail: 'wrong recipient' }]);
    });
  });

  it('compares with an allowlist entry in any case', async () => {
    const { deliver } = await setup({ photoSenders: ['  Alex@Example.com '] });

    expect((await deliver(eml('allowed-jpeg.eml'))).result.added).toBe(1);
  });

  it.each([
    ['an empty sender (a bounce)', ''],
    ['the null reverse-path', '<>'],
    ['text that is not an address', 'alex'],
    ['two addresses', `${ALEX}, ${STRANGER}`],
    ['an address followed by text', `<${ALEX}> and more`],
    ['a sender that only contains the allowed one', `x${ALEX}`],
  ])('%s is rejected', async (_what, from) => {
    const { deliver, r2, log } = await setup();

    const { rejections } = await deliver(eml('allowed-jpeg.eml'), { from });

    expect(rejections).toEqual(['Not accepted']);
    expect(r2.objects.size).toBe(0);
    expect(await log()).toMatchObject([{ outcome: 'rejected', detail: 'sender not allowed' }]);
  });

  it('a missing IMAGES binding skips each image and stores nothing', async () => {
    const { deliver, r2, photos, log } = await setup();

    const { result, rejections } = await deliver(
      mimeOf([JPEG, { mime: 'image/heic', name: 'IMG_0001.HEIC', bytes: HEIC }]),
      { withImages: false },
    );

    expect(rejections).toEqual([]);
    expect(result).toEqual({
      added: 0,
      skipped: [
        { name: 'park.jpg', reason: 'images binding missing' },
        { name: 'IMG_0001.HEIC', reason: 'images binding missing' },
      ],
    });
    expect(r2.objects.size).toBe(0);
    expect(await photos()).toEqual([]);
    expect((await log()).map((row) => [row.outcome, row.detail])).toEqual([
      ['skipped', 'images binding missing (park.jpg)'],
      ['skipped', 'images binding missing (IMG_0001.HEIC)'],
    ]);
  });

  it('attachments that are not images are skipped, and the images beside them are added', async () => {
    const { deliver, images, log } = await setup();

    const { result } = await deliver(
      mimeOf([
        { mime: 'application/pdf', name: 'tickets.pdf', bytes: encode('%PDF-1.4 synthetic') },
        JPEG,
        { mime: 'text/vcard', bytes: encode('BEGIN:VCARD\nEND:VCARD') },
      ]),
    );

    expect(result).toEqual({
      added: 1,
      skipped: [
        { name: 'tickets.pdf', reason: 'not an image' },
        { name: '', reason: 'not an image' },
      ],
    });
    expect(images.inputs).toHaveLength(1);
    expect((await log()).map((row) => [row.outcome, row.detail])).toEqual([
      ['skipped', 'not an image (tickets.pdf)'],
      ['accepted', null],
      ['skipped', 'not an image'],
    ]);
  });

  it('takes at most ten images from a message and skips the rest', async () => {
    const { deliver, images, r2, log } = await setup();
    expect(MAX_IMAGES_PER_MESSAGE).toBe(10);

    const { result } = await deliver(mimeOf(Array.from({ length: 12 }, (_, i) => ({ ...JPEG, name: `p${i + 1}.jpg` }))));

    expect(result.added).toBe(10);
    expect(result.skipped).toEqual([
      { name: 'p11.jpg', reason: 'too many images' },
      { name: 'p12.jpg', reason: 'too many images' },
    ]);
    expect(images.inputs).toHaveLength(10);
    expect(r2.objects.size).toBe(10);
    expect((await log()).filter((row) => row.outcome === 'skipped').map((row) => row.detail)).toEqual([
      'too many images (p11.jpg)',
      'too many images (p12.jpg)',
    ]);
  });

  it('a message without attachments adds nothing, is not refused, and says so in the log', async () => {
    const { deliver, log } = await setup();

    const { result, rejections } = await deliver(mimeOf([]));

    expect(result).toEqual({ added: 0, skipped: [] });
    expect(rejections).toEqual([]);
    expect(await log()).toMatchObject([{ sender: ALEX, outcome: 'skipped', detail: 'no attachments' }]);
  });

  it('cuts a long file name in the log and in the result to 100 characters', async () => {
    const { deliver, log } = await setup();
    const name = `${'x'.repeat(150)}.pdf`;

    const { result } = await deliver(mimeOf([{ mime: 'application/pdf', name, bytes: encode('%PDF') }]));

    expect(result.skipped[0]!.name).toBe(name.slice(0, 100));
    expect((await log())[0]!.detail).toBe(`not an image (${name.slice(0, 100)})`);
  });

  it('never logs the subject or the body', async () => {
    const { deliver, log } = await setup();

    await deliver(mimeOf([JPEG, { mime: 'application/pdf', name: 'a.pdf', bytes: encode('%PDF') }]));
    await deliver(eml('stranger.eml'), { from: STRANGER });

    const everything = JSON.stringify(await log());
    expect(everything).not.toContain('Subject line');
    expect(everything).not.toContain('Body text');
    expect(everything).not.toContain('You have won');
  });

  describe('what the Images binding hands back', () => {
    const cases: [string, (images: ReturnType<typeof makeImages>) => void, string][] = [
      ['a PNG', (images) => void (images.produce = () => fixture('notjpeg.png')), 'not a JPEG'],
      ['a progressive JPEG', (images) => void (images.produce = () => fixture('progressive-64x48.jpg')), 'progressive JPEG'],
      ['a JPEG wider than 1280', (images) => void (images.produce = () => withFrame(fixture('1280x800.jpg'), { width: 1281 })), 'larger than 1280×800'],
      ['a JPEG taller than 800', (images) => void (images.produce = () => withFrame(fixture('1280x800.jpg'), { height: 801 })), 'larger than 1280×800'],
      ['a JPEG over 2 MB', (images) => void (images.produce = () => padTo(fixture('1280x800.jpg'), 2 * MiB + 1)), 'larger than 2 MB'],
      ['bytes whose size info() reads differently', (images) => void (images.describe = (b) => ({ format: 'image/jpeg', fileSize: b.byteLength, width: 640, height: 400 })), 'size mismatch'],
      ['bytes info() says are not a JPEG', (images) => void (images.describe = (b) => ({ format: 'image/webp', fileSize: b.byteLength, width: 1280, height: 800 })), 'not a JPEG'],
      ['bytes info() cannot read', (images) => void (images.describe = () => { throw imagesError(9412, 'not an image'); }), 'not readable'],
    ];

    it.each(cases)('is not stored when it is %s', async (_what, arrange, why) => {
      const { deliver, images, r2, photos, log } = await setup();
      arrange(images);

      const { result } = await deliver(eml('allowed-jpeg.eml'));

      expect(result).toEqual({ added: 0, skipped: [{ name: 'park.jpg', reason: `unusable output: ${why}` }] });
      expect(r2.objects.size).toBe(0);
      expect(await photos()).toEqual([]);
      expect(await log()).toMatchObject([{ outcome: 'skipped', detail: `unusable output: ${why} (park.jpg)` }]);
    });

    it('is read back with info(), and the row records the size', async () => {
      const { deliver, images, photos } = await setup();
      images.produce = () => fixture('portrait-600x800.jpg');

      await deliver(eml('allowed-jpeg.eml'));

      expect(images.infoCalls).toEqual([fixture('portrait-600x800.jpg')]);
      expect(await photos()).toMatchObject([{ width: 600, height: 800 }]);
    });
  });

  it('removes the stored picture when its row cannot be saved, and lets the error out', async () => {
    const { db, deliver, r2, photos } = await setup();
    const failing = {
      prepare: (sql: string) => {
        if (sql.startsWith('INSERT INTO photos')) throw new Error('D1 is down');
        return db.prepare(sql);
      },
    } as unknown as D1Database;

    await expect(deliver(eml('allowed-jpeg.eml'), { db: failing })).rejects.toThrow('D1 is down');

    expect(r2.objects.size).toBe(0);
    expect(await photos()).toEqual([]);
  });

  it('a message that cannot be read is refused and logged', async () => {
    const { db, r2, log } = await setup();
    const rejections: string[] = [];
    const broken = new ReadableStream<Uint8Array>({ start: (controller) => controller.error(new Error('stream broke')) });

    const result = await ingestEmail(
      { from: ALEX, to: SECRET, raw: broken, rawSize: 100, setReject: (reason) => void rejections.push(reason) },
      { db, photos: r2.bucket, images: makeImages().binding, now: T0 },
    );

    expect(result).toEqual({ added: 0, skipped: [] });
    expect(rejections).toEqual(['Not accepted']);
    expect(await log()).toMatchObject([{ sender: ALEX, outcome: 'rejected', detail: 'unreadable message' }]);
  });

  it('still refuses when the log cannot be written', async () => {
    const { db, r2 } = await setup();
    const noLog = {
      prepare: (sql: string) => {
        if (sql.startsWith('INSERT INTO photo_ingest_log')) throw new Error('D1 is down');
        return db.prepare(sql);
      },
    } as unknown as D1Database;
    const rejections: string[] = [];

    const result = await ingestEmail(
      { from: STRANGER, to: SECRET, raw: new ReadableStream(), rawSize: 10, setReject: (reason) => void rejections.push(reason) },
      { db: noLog, photos: r2.bucket, images: makeImages().binding, now: T0 },
    );

    expect(result).toEqual({ added: 0, skipped: [] });
    expect(rejections).toEqual(['Not accepted']);
    expect(console.error).toHaveBeenCalledWith('Photo ingest log failed:', 'Error');
  });

  it('every refusal gives the sender the same text', async () => {
    const { deliver } = await setup();

    const wrongRecipient = await deliver(eml('allowed-jpeg.eml'), { to: 'other@example.com' });
    const stranger = await deliver(eml('allowed-jpeg.eml'), { from: STRANGER });
    const oversize = await deliver(eml('allowed-jpeg.eml'), { rawSize: 26 * MiB });

    expect([wrongRecipient.rejections, stranger.rejections, oversize.rejections]).toEqual([['Not accepted'], ['Not accepted'], ['Not accepted']]);
  });
});

describe('the Worker email handler', () => {
  it('hands the message to ingest with the Worker bindings', async () => {
    const { db, r2, images, photos } = await setup();
    const raw = eml('allowed-jpeg.eml');
    const rejections: string[] = [];
    const message = {
      from: ALEX,
      to: SECRET,
      raw: new Response(raw).body!,
      rawSize: raw.byteLength,
      setReject: (reason: string) => void rejections.push(reason),
    };
    const env = { DB: db, PHOTOS: r2.bucket, IMAGES: images.binding };

    await worker.email(message as unknown as ForwardableEmailMessage, env as never);

    expect(rejections).toEqual([]);
    expect(await photos()).toMatchObject([{ source: 'email', sender: ALEX }]);
    expect(images.inputs).toHaveLength(1);
  });

  it('refuses a stranger, and does not need an IMAGES binding to do so', async () => {
    const { db, r2, log } = await setup();
    const rejections: string[] = [];
    const message = {
      from: STRANGER,
      to: SECRET,
      raw: new Response(eml('stranger.eml')).body!,
      rawSize: 100,
      setReject: (reason: string) => void rejections.push(reason),
    };

    await worker.email(message as unknown as ForwardableEmailMessage, { DB: db, PHOTOS: r2.bucket } as never);

    expect(rejections).toEqual(['Not accepted']);
    expect(await log()).toMatchObject([{ sender: '@example.net', outcome: 'rejected' }]);
  });
});
