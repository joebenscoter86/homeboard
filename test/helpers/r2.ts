// An in-memory stand-in for the PHOTOS R2 bucket. It has the three methods the photo routes call
// (`put`, `get`, `delete`) and is cast to `R2Bucket`, so a route that reaches for another one fails loudly.

export interface FakeR2 {
  bucket: R2Bucket;
  /** Stored objects by key. */
  objects: Map<string, { bytes: Uint8Array; contentType: string | undefined }>;
  /** Every key `get` was asked for, in order, found or not. */
  gets: string[];
  /** Make the next `delete` calls throw, as an R2 outage would. */
  failDeletes(on: boolean): void;
}

export function makeR2(): FakeR2 {
  const objects: FakeR2['objects'] = new Map();
  const gets: string[] = [];
  let deletesFail = false;

  const bucket = {
    async put(key: string, value: Uint8Array, options?: { httpMetadata?: { contentType?: string } }) {
      objects.set(key, { bytes: new Uint8Array(value), contentType: options?.httpMetadata?.contentType });
      return { key, size: value.byteLength };
    },
    async get(key: string) {
      gets.push(key);
      const stored = objects.get(key);
      if (!stored) return null;
      const bytes = stored.bytes;
      return {
        key,
        size: bytes.byteLength,
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(bytes);
            controller.close();
          },
        }),
      };
    },
    async delete(key: string) {
      if (deletesFail) throw new Error('R2 is down');
      objects.delete(key);
    },
  };

  return { bucket: bucket as unknown as R2Bucket, objects, gets, failDeletes: (on) => (deletesFail = on) };
}
