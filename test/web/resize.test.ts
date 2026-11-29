import { afterEach, describe, expect, it, vi } from 'vitest';
import { fitWithin, resizeToJpeg } from '../../web/app/resize';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('fitWithin', () => {
  it('scales a landscape phone photo to fit 1280×800', () => {
    expect(fitWithin(4032, 3024)).toEqual({ width: 1067, height: 800 });
  });

  it('scales a portrait phone photo to fit 1280×800', () => {
    expect(fitWithin(3024, 4032)).toEqual({ width: 600, height: 800 });
  });

  it('never upscales', () => {
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 });
    expect(fitWithin(1280, 800)).toEqual({ width: 1280, height: 800 });
    expect(fitWithin(1, 1)).toEqual({ width: 1, height: 1 });
  });

  it('fits a picture that is wider than the frame but not taller', () => {
    expect(fitWithin(2560, 400)).toEqual({ width: 1280, height: 200 });
  });

  it('takes other limits', () => {
    expect(fitWithin(2000, 1000, 500, 500)).toEqual({ width: 500, height: 250 });
  });

  it('keeps a very thin picture at least one pixel on each side', () => {
    expect(fitWithin(20_000, 10)).toEqual({ width: 1280, height: 1 });
  });
});

describe('resizeToJpeg', () => {
  const JPEG = new Blob(['jpeg'], { type: 'image/jpeg' });

  /** A stand-in canvas: records what is drawn, and "encodes" to `encoded` (null is a failed encode). */
  function stubCanvas(encoded: Blob | null = JPEG) {
    const context = { fillStyle: '', fillRect: vi.fn(), drawImage: vi.fn() };
    const canvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => context),
      toBlob: vi.fn((done: (blob: Blob | null) => void) => done(encoded)),
    };
    vi.stubGlobal('document', { createElement: vi.fn(() => canvas) });
    return { canvas, context };
  }

  const photo = new File(['x'], 'IMG_0001.HEIC', { type: 'image/heic' });

  it('decodes with the EXIF orientation applied, draws at the fitted size and encodes a JPEG', async () => {
    const { canvas, context } = stubCanvas();
    const bitmap = { width: 4032, height: 3024, close: vi.fn() };
    const createImageBitmap = vi.fn(async () => bitmap);
    vi.stubGlobal('createImageBitmap', createImageBitmap);

    const blob = await resizeToJpeg(photo);

    expect(blob).toBe(JPEG);
    expect(createImageBitmap).toHaveBeenCalledWith(photo, { imageOrientation: 'from-image' });
    expect([canvas.width, canvas.height]).toEqual([1067, 800]);
    expect(context.drawImage).toHaveBeenCalledWith(bitmap, 0, 0, 1067, 800);
    expect(canvas.toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/jpeg', 0.82);
    expect(bitmap.close).toHaveBeenCalledOnce();
  });

  it('paints white first, so a transparent PNG does not turn black', async () => {
    const { context } = stubCanvas();
    vi.stubGlobal('createImageBitmap', async () => ({ width: 100, height: 50, close: vi.fn() }));

    await resizeToJpeg(photo);

    expect(context.fillStyle).toBe('#fff');
    expect(context.fillRect).toHaveBeenCalledWith(0, 0, 100, 50);
    expect(context.fillRect.mock.invocationCallOrder[0]).toBeLessThan(context.drawImage.mock.invocationCallOrder[0]!);
  });

  it('takes the quality as an argument', async () => {
    const { canvas } = stubCanvas();
    vi.stubGlobal('createImageBitmap', async () => ({ width: 100, height: 50, close: vi.fn() }));

    await resizeToJpeg(photo, 0.5);

    expect(canvas.toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/jpeg', 0.5);
  });

  describe('when createImageBitmap cannot decode the file', () => {
    /** An <img> that "loads" a picture of the given size, or fails. */
    function stubImage(size: { naturalWidth: number; naturalHeight: number } | null) {
      class FakeImage {
        naturalWidth = size?.naturalWidth ?? 0;
        naturalHeight = size?.naturalHeight ?? 0;
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        set src(_url: string) {
          queueMicrotask(() => (size ? this.onload?.() : this.onerror?.()));
        }
      }
      vi.stubGlobal('Image', FakeImage);
      vi.stubGlobal('createImageBitmap', () => Promise.reject(new Error('unsupported')));
      vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:fake');
      return vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    }

    it('falls back to an <img> element and lets go of its object URL', async () => {
      const { canvas, context } = stubCanvas();
      const revoke = stubImage({ naturalWidth: 3024, naturalHeight: 4032 });

      const blob = await resizeToJpeg(photo);

      expect(blob).toBe(JPEG);
      expect([canvas.width, canvas.height]).toEqual([600, 800]);
      expect(context.drawImage).toHaveBeenCalledWith(expect.any(Object), 0, 0, 600, 800);
      expect(revoke).toHaveBeenCalledWith('blob:fake');
    });

    it('says the picture could not be read when the <img> cannot decode it either', async () => {
      stubCanvas();
      const revoke = stubImage(null);

      await expect(resizeToJpeg(photo)).rejects.toThrow('could not be read');
      expect(revoke).toHaveBeenCalledWith('blob:fake');
    });
  });

  it('rejects when the canvas cannot encode', async () => {
    stubCanvas(null);
    vi.stubGlobal('createImageBitmap', async () => ({ width: 100, height: 50, close: vi.fn() }));

    await expect(resizeToJpeg(photo)).rejects.toThrow('could not be saved as a JPEG');
  });

  it('lets go of the decoded picture even when encoding fails', async () => {
    stubCanvas(null);
    const bitmap = { width: 100, height: 50, close: vi.fn() };
    vi.stubGlobal('createImageBitmap', async () => bitmap);

    await expect(resizeToJpeg(photo)).rejects.toThrow();
    expect(bitmap.close).toHaveBeenCalledOnce();
  });
});
