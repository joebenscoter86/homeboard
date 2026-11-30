// Telnyx inbound-message webhooks: the signature check and the parser. The route that uses them
// (`POST /api/sms/telnyx`) is public, so the signature is the only thing that stops a stranger from
// putting a note on the fridge. Telnyx signs `${timestamp}|${rawBody}` with Ed25519, sends the
// signature as base64 in `telnyx-signature-ed25519` and the Unix-seconds time in `telnyx-timestamp`.

/** How far the signed timestamp may be from now, in either direction, in seconds. */
const TOLERANCE_SECONDS = 300;

/** The base64 text as bytes, or null when it is not valid base64. Never throws. */
function fromBase64(value: string): Uint8Array | null {
  try {
    const binary = atob(value);
    return Uint8Array.from(binary, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/**
 * True only when `signatureB64` is Telnyx's Ed25519 signature of `${timestamp}|${rawBody}` under
 * `publicKeyB64` (the raw 32-byte key, base64) and the timestamp is within 300 s of `nowMs`.
 * False for a bad key, a bad signature, a non-numeric timestamp or a stale one. It never throws.
 */
export async function verifyTelnyxSignature(input: {
  publicKeyB64: string;
  signatureB64: string;
  timestamp: string;
  rawBody: string;
  nowMs: number;
}): Promise<boolean> {
  try {
    const { publicKeyB64, signatureB64, timestamp, rawBody, nowMs } = input;
    // Digits only, so `Number` cannot read hex, exponents, spaces or an empty string as a time.
    if (!/^\d{1,15}$/.test(timestamp)) return false;
    if (!(Math.abs(nowMs / 1000 - Number(timestamp)) <= TOLERANCE_SECONDS)) return false;
    const key = fromBase64(publicKeyB64);
    const signature = fromBase64(signatureB64);
    if (!key || key.length !== 32 || !signature || signature.length !== 64) return false;
    const publicKey = await crypto.subtle.importKey('raw', key, { name: 'Ed25519' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'Ed25519' }, publicKey, signature, new TextEncoder().encode(`${timestamp}|${rawBody}`));
  } catch {
    return false;
  }
}

/** The fields of an inbound text message that the Worker uses. `text` is as sent, not trimmed. */
export type InboundSms = { eventId: string; eventType: string; from: string; to: string; text: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const nonEmptyString = (value: unknown): value is string => typeof value === 'string' && value !== '';

/**
 * The webhook body's `data.id`, `data.event_type`, `data.payload.from.phone_number`,
 * `data.payload.to[0].phone_number` and `data.payload.text` (`''` when it is missing), or null for
 * any other shape.
 */
export function parseInbound(body: unknown): InboundSms | null {
  if (!isRecord(body) || !isRecord(body.data)) return null;
  const { id, event_type: eventType, payload } = body.data;
  if (!nonEmptyString(id) || !nonEmptyString(eventType) || !isRecord(payload)) return null;
  const from = isRecord(payload.from) ? payload.from.phone_number : undefined;
  const first = Array.isArray(payload.to) ? payload.to[0] : undefined;
  const to = isRecord(first) ? first.phone_number : undefined;
  if (!nonEmptyString(from) || !nonEmptyString(to)) return null;
  return { eventId: id, eventType, from, to, text: typeof payload.text === 'string' ? payload.text : '' };
}
