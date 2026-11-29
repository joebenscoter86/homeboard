// A stand-in for the Cloudflare Images binding. Nothing is decoded: it records what the code under
// test asks of it (the bytes of each input stream, the transform and the output options) and answers
// from two functions a test can replace. Cast to `ImagesBinding`, so a call the code makes that is
// not modelled here (`text`, `hosted`) fails loudly.
import { jpegSize } from '../../src/photos/jpeg';
import { fixture } from './jpeg';

export interface FakeImages {
  binding: ImagesBinding;
  /** Each `input()` call, in order: whether it was given a stream, and its bytes once `output()` read them. */
  inputs: { isStream: boolean; bytes: Uint8Array }[];
  /** The options of every `transform()` call. */
  transforms: ImageTransform[];
  /** The options of every `output()` call. */
  outputs: ImageOutputOptions[];
  /** The bytes of every stream `info()` was given. */
  infoCalls: Uint8Array[];
  /** What `output()` resolves to for an input. Default: a baseline 1280×800 JPEG. Throw to fail the transform. */
  produce: (input: Uint8Array) => Uint8Array | Promise<Uint8Array>;
  /** What `info()` answers for some bytes. Default: what their JPEG header says. Throw to fail. */
  describe: (bytes: Uint8Array) => ImageInfoResponse;
}

/** A transform error as the binding raises it: an `Error` with a numeric `code`. */
export const imagesError = (code: number, message: string): Error => Object.assign(new Error(message), { code });

const readAll = async (stream: ReadableStream<Uint8Array>): Promise<Uint8Array> => new Uint8Array(await new Response(stream).arrayBuffer());

export function makeImages(): FakeImages {
  const fake: FakeImages = {
    binding: undefined as unknown as ImagesBinding,
    inputs: [],
    transforms: [],
    outputs: [],
    infoCalls: [],
    produce: () => fixture('1280x800.jpg'),
    describe: (bytes) => {
      const size = jpegSize(bytes);
      return size ? { format: 'image/jpeg', fileSize: bytes.byteLength, ...size } : { format: 'image/png', fileSize: bytes.byteLength, width: 1, height: 1 };
    },
  };

  fake.binding = {
    input(stream: ReadableStream<Uint8Array>) {
      const entry = { isStream: typeof stream?.getReader === 'function', bytes: new Uint8Array() };
      fake.inputs.push(entry);
      const transformer = {
        transform(options: ImageTransform) {
          fake.transforms.push(options);
          return transformer;
        },
        async output(options: ImageOutputOptions) {
          fake.outputs.push(options);
          entry.bytes = await readAll(stream);
          const out = await fake.produce(entry.bytes);
          return {
            response: () => new Response(out, { headers: { 'Content-Type': options.format } }),
            contentType: () => options.format,
            image: () => new Response(out).body as ReadableStream<Uint8Array>,
          };
        },
      };
      return transformer;
    },
    async info(stream: ReadableStream<Uint8Array>) {
      const bytes = await readAll(stream);
      fake.infoCalls.push(bytes);
      return fake.describe(bytes);
    },
  } as unknown as ImagesBinding;

  return fake;
}
