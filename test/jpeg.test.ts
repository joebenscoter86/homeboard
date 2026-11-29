import { describe, expect, it } from 'vitest';
import { checkPhoto, jpegInfo, jpegSize, MAX_PHOTO_BYTES } from '../src/photos/jpeg';
import { fixture, frame, frameAt, jpegOf, padTo, withFrame } from './helpers/jpeg';

describe('jpegSize', () => {
  it('jpegSize reads 1280x800 and 600x800', () => {
    expect(jpegSize(fixture('1280x800.jpg'))).toEqual({ width: 1280, height: 800 });
    expect(jpegSize(fixture('portrait-600x800.jpg'))).toEqual({ width: 600, height: 800 });
  });

  it('jpegSize null for png', () => {
    expect(jpegSize(fixture('notjpeg.png'))).toBeNull();
  });

  it('reads a progressive file (SOF2) and an extended sequential one (SOF1)', () => {
    expect(jpegSize(fixture('progressive-64x48.jpg'))).toEqual({ width: 64, height: 48 });
    expect(jpegSize(withFrame(fixture('1280x800.jpg'), { marker: 0xc1 }))).toEqual({ width: 1280, height: 800 });
  });

  it('skips segments by their length, so bytes that look like a frame header inside one are not read', () => {
    // An EXIF-style APP1 segment carrying a thumbnail's frame header (FF C0 ... 0x0010 x 0x0010) before the real one.
    const thumbnail = [0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, ...frame(16, 16)];
    const bytes = jpegOf([0xe1, [...thumbnail, 0xff, 0xc0]], [0xdb, [0, 1, 2, 3]], [0xc0, frame(1200, 750)]);

    expect(jpegSize(bytes)).toEqual({ width: 1200, height: 750 });
  });

  it('steps over fill bytes and markers that carry no length', () => {
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xff, 0xff, 0x01, 0xff, 0xd0, 0xff, 0xc0, 0x00, 0x11, ...frame(300, 200), 0xff, 0xd9]);

    expect(jpegSize(bytes)).toEqual({ width: 300, height: 200 });
  });

  it.each<[string, () => Uint8Array]>([
    ['nothing', () => new Uint8Array()],
    ['one byte', () => new Uint8Array([0xff])],
    ['a start-of-image marker alone', () => new Uint8Array([0xff, 0xd8])],
    ['no 0xFF after the start-of-image marker', () => new Uint8Array([0xff, 0xd8, 0x00, 0x10, 0x00, 0x00])],
    ['a frame header with no start-of-image marker before it', () => new Uint8Array([0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, ...frame(10, 10)])],
    ['text', () => new TextEncoder().encode('<html><body>not a photo</body></html>')],
    ['a file cut off inside the frame header', () => fixture('1280x800.jpg').slice(0, frameAt(fixture('1280x800.jpg')) + 6)],
    ['a segment that claims to run past the end', () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xff, 0x00])],
    ['a segment shorter than its own length field', () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x01, 0xff, 0xc0])],
    ['image data before any frame header', () => jpegOf([0xda, [0, 0, 0]], [0xc0, frame(100, 100)])],
    ['an end-of-image marker before any frame header', () => new Uint8Array([0xff, 0xd8, 0xff, 0xd9])],
    ['a width of 0', () => withFrame(fixture('1280x800.jpg'), { width: 0 })],
    ['a height of 0, which a decoder would have to read from a later marker', () => withFrame(fixture('1280x800.jpg'), { height: 0 })],
    ['a lossless frame (SOF3)', () => withFrame(fixture('1280x800.jpg'), { marker: 0xc3 })],
    ['an arithmetic-coded frame (SOF9)', () => jpegOf([0xc9, frame(100, 100)])],
    ['12-bit samples', () => withFrame(fixture('1280x800.jpg'), { precision: 12 })],
  ])('null for %s', (_what, make) => {
    expect(jpegSize(make())).toBeNull();
  });

  it('does not read past a short buffer', () => {
    const whole = fixture('1280x800.jpg');
    for (let length = 0; length < 40; length++) expect(() => jpegSize(whole.slice(0, length))).not.toThrow();
  });
});

describe('jpegInfo', () => {
  it('says whether the file is progressive', () => {
    expect(jpegInfo(fixture('1280x800.jpg'))).toEqual({ width: 1280, height: 800, progressive: false });
    expect(jpegInfo(fixture('progressive-64x48.jpg'))).toEqual({ width: 64, height: 48, progressive: true });
  });
});

describe('checkPhoto', () => {
  it('accepts a baseline JPEG that fits, in landscape or portrait, and gives its size', () => {
    expect(checkPhoto(fixture('1280x800.jpg'))).toEqual({ ok: true, width: 1280, height: 800 });
    expect(checkPhoto(fixture('portrait-600x800.jpg'))).toEqual({ ok: true, width: 600, height: 800 });
  });

  it('accepts a file of exactly 2 MB and refuses one byte more', () => {
    expect(checkPhoto(padTo(fixture('1280x800.jpg'), MAX_PHOTO_BYTES)).ok).toBe(true);
    expect(checkPhoto(padTo(fixture('1280x800.jpg'), MAX_PHOTO_BYTES + 1))).toEqual({ ok: false, reason: 'larger than 2 MB' });
  });

  it('gives each refusal one short fixed reason', () => {
    const base = fixture('1280x800.jpg');
    expect(checkPhoto(fixture('notjpeg.png'))).toEqual({ ok: false, reason: 'not a JPEG' });
    expect(checkPhoto(new Uint8Array())).toEqual({ ok: false, reason: 'not a JPEG' });
    expect(checkPhoto(fixture('progressive-64x48.jpg'))).toEqual({ ok: false, reason: 'progressive JPEG' });
    expect(checkPhoto(withFrame(base, { width: 1600, height: 1200 }))).toEqual({ ok: false, reason: 'larger than 1280×800' });
  });

  it('checks each side against its own limit: 1280 wide, 800 tall', () => {
    const base = fixture('1280x800.jpg');
    expect(checkPhoto(withFrame(base, { width: 1281 })).ok).toBe(false);
    expect(checkPhoto(withFrame(base, { height: 801 })).ok).toBe(false);
    expect(checkPhoto(withFrame(base, { width: 1280, height: 800 })).ok).toBe(true);
    // A portrait photo is not turned sideways to fit: 800 wide and 1280 tall is too tall.
    expect(checkPhoto(withFrame(base, { width: 800, height: 1280 })).ok).toBe(false);
  });

  it('checks the size first, so an oversize file is refused as oversize whatever it holds', () => {
    expect(checkPhoto(new Uint8Array(MAX_PHOTO_BYTES + 1))).toEqual({ ok: false, reason: 'larger than 2 MB' });
  });
});
