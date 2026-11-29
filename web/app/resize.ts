// Shrinks a picked photo in the browser before it is uploaded. The frame has 1 GB of RAM and the
// Worker only stores baseline JPEGs that fit 1280×800 (see checkPhoto in src/photos/jpeg.ts), so a
// 12 MP HEIC from an iPhone becomes a ~200 KB JPEG here, with its EXIF rotation already applied.

const MAX_WIDTH = 1280;
const MAX_HEIGHT = 800;

/**
 * The size to draw `w`×`h` at so it fits `maxW`×`maxH`, keeping its proportions. A picture that
 * already fits is returned as it is (never upscaled), and no side is ever less than one pixel.
 */
export function fitWithin(w: number, h: number, maxW = MAX_WIDTH, maxH = MAX_HEIGHT): { width: number; height: number } {
  const scale = Math.min(1, maxW / w, maxH / h);
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

/** A decoded picture, ready to draw. `release` frees what decoding holds on to. */
interface Decoded {
  image: CanvasImageSource;
  width: number;
  height: number;
  release(): void;
}

/** With the EXIF orientation applied. Browsers without `imageOrientation` support throw, and the <img> path takes over. */
async function decodeBitmap(file: File): Promise<Decoded> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  return { image: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() };
}

/** An <img> applies the EXIF orientation by itself, in every current browser. */
function decodeImage(file: File): Promise<Decoded> {
  const url = URL.createObjectURL(file);
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () =>
      resolve({ image: img, width: img.naturalWidth, height: img.naturalHeight, release: () => URL.revokeObjectURL(url) });
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('This picture could not be read.'));
    };
    img.src = url;
  });
}

async function decode(file: File): Promise<Decoded> {
  try {
    return await decodeBitmap(file);
  } catch {
    return decodeImage(file);
  }
}

function encode(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('This picture could not be saved as a JPEG.'))),
      'image/jpeg',
      quality,
    );
  });
}

/** `file` as a baseline JPEG that fits 1280×800, at the given JPEG quality (0 to 1). */
export async function resizeToJpeg(file: File, quality = 0.82): Promise<Blob> {
  const picture = await decode(file);
  try {
    const { width, height } = fitWithin(picture.width, picture.height);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('This browser cannot resize pictures.');
    // JPEG has no transparency: without this, a transparent PNG would come out black.
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, height);
    context.drawImage(picture.image, 0, 0, width, height);
    return await encode(canvas, quality);
  } finally {
    picture.release();
  }
}
