import { describe, expect, it } from 'vitest';
import { parseInbound, verifyTelnyxSignature } from '../src/sms/telnyx';

const b64 = (bytes: ArrayBuffer | Uint8Array): string => btoa(String.fromCharCode(...new Uint8Array(bytes)));

async function keypair() {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const publicKeyB64 = b64(await crypto.subtle.exportKey('raw', pair.publicKey));
  const sign = async (timestamp: string, body: string) =>
    b64(await crypto.subtle.sign({ name: 'Ed25519' }, pair.privateKey, new TextEncoder().encode(`${timestamp}|${body}`)));
  return { publicKeyB64, sign };
}

const NOW_S = 1796006662;
const NOW_MS = NOW_S * 1000;
const BODY = '{"data":{"id":"evt-1"}}';

describe('verifyTelnyxSignature', () => {
  it('accepts a valid signature', async () => {
    const { publicKeyB64, sign } = await keypair();
    const timestamp = String(NOW_S);
    const signatureB64 = await sign(timestamp, BODY);
    expect(await verifyTelnyxSignature({ publicKeyB64, signatureB64, timestamp, rawBody: BODY, nowMs: NOW_MS })).toBe(true);
  });

  it('rejects a body changed by one byte', async () => {
    const { publicKeyB64, sign } = await keypair();
    const timestamp = String(NOW_S);
    const signatureB64 = await sign(timestamp, BODY);
    const rawBody = BODY.replace('evt-1', 'evt-2');
    expect(await verifyTelnyxSignature({ publicKeyB64, signatureB64, timestamp, rawBody, nowMs: NOW_MS })).toBe(false);
  });

  it('allows 299 s of clock difference and rejects 301 s, in either direction', async () => {
    const { publicKeyB64, sign } = await keypair();
    for (const [age, expected] of [[299, true], [301, false], [-299, true], [-301, false]] as const) {
      const timestamp = String(NOW_S - age);
      const signatureB64 = await sign(timestamp, BODY);
      expect(await verifyTelnyxSignature({ publicKeyB64, signatureB64, timestamp, rawBody: BODY, nowMs: NOW_MS })).toBe(expected);
    }
  });

  it('rejects another keypair\'s signature', async () => {
    const mine = await keypair();
    const other = await keypair();
    const timestamp = String(NOW_S);
    const signatureB64 = await other.sign(timestamp, BODY);
    expect(await verifyTelnyxSignature({ publicKeyB64: mine.publicKeyB64, signatureB64, timestamp, rawBody: BODY, nowMs: NOW_MS })).toBe(false);
  });

  it('returns false, without throwing, for a bad key or signature', async () => {
    const { publicKeyB64, sign } = await keypair();
    const timestamp = String(NOW_S);
    const signatureB64 = await sign(timestamp, BODY);
    const base = { publicKeyB64, signatureB64, timestamp, rawBody: BODY, nowMs: NOW_MS };
    expect(await verifyTelnyxSignature({ ...base, publicKeyB64: 'not-base64' })).toBe(false);
    expect(await verifyTelnyxSignature({ ...base, publicKeyB64: '' })).toBe(false);
    expect(await verifyTelnyxSignature({ ...base, publicKeyB64: b64(new Uint8Array(31)) })).toBe(false);
    expect(await verifyTelnyxSignature({ ...base, signatureB64: '***' })).toBe(false);
    expect(await verifyTelnyxSignature({ ...base, signatureB64: '' })).toBe(false);
    expect(await verifyTelnyxSignature({ ...base, signatureB64: b64(new Uint8Array(63)) })).toBe(false);
  });

  it('rejects a non-numeric timestamp', async () => {
    const { publicKeyB64, sign } = await keypair();
    for (const timestamp of ['', 'abc', '1796006662abc', '1796006662.5', '-1', ' 1796006662']) {
      const signatureB64 = await sign(timestamp, BODY);
      expect(await verifyTelnyxSignature({ publicKeyB64, signatureB64, timestamp, rawBody: BODY, nowMs: NOW_MS })).toBe(false);
    }
  });

  it('rejects a valid signature presented with another in-window timestamp', async () => {
    const { publicKeyB64, sign } = await keypair();
    const signatureB64 = await sign(String(NOW_S), BODY);
    const timestamp = String(NOW_S + 1);
    expect(await verifyTelnyxSignature({ publicKeyB64, signatureB64, timestamp, rawBody: BODY, nowMs: NOW_MS })).toBe(false);
  });
});

const webhook = (overrides: Record<string, unknown> = {}) => ({
  data: {
    event_type: 'message.received',
    id: '11111111-2222-3333-4444-555555555555',
    occurred_at: '2026-11-29T18:04:22.123+00:00',
    payload: {
      from: { phone_number: '+15550100001', carrier: 'Example', line_type: 'Wireless' },
      to: [{ phone_number: '+15550100002', status: 'webhook_delivered' }],
      text: 'buy milk ',
      received_at: '2026-11-29T18:04:22.000+00:00',
      ...overrides,
    },
  },
  meta: { attempt: 1 },
});

describe('parseInbound', () => {
  it('reads the five fields, keeping the text as sent', () => {
    expect(parseInbound(webhook())).toEqual({
      eventId: '11111111-2222-3333-4444-555555555555',
      eventType: 'message.received',
      from: '+15550100001',
      to: '+15550100002',
      text: 'buy milk ',
    });
  });

  it('defaults a missing or non-string text to an empty string', () => {
    expect(parseInbound(webhook({ text: undefined }))?.text).toBe('');
    expect(parseInbound(webhook({ text: null }))?.text).toBe('');
  });

  it('returns null for any other shape', () => {
    expect(parseInbound({})).toBeNull();
    expect(parseInbound('x')).toBeNull();
    expect(parseInbound(null)).toBeNull();
    expect(parseInbound([])).toBeNull();
    expect(parseInbound(webhook({ from: {} }))).toBeNull();
    expect(parseInbound(webhook({ from: null }))).toBeNull();
    expect(parseInbound(webhook({ to: [] }))).toBeNull();
    expect(parseInbound(webhook({ to: [{}] }))).toBeNull();
    expect(parseInbound(webhook({ to: 'x' }))).toBeNull();
    const noId = webhook() as { data: { id?: string } };
    delete noId.data.id;
    expect(parseInbound(noId)).toBeNull();
    const noType = webhook() as { data: { event_type?: string } };
    delete noType.data.event_type;
    expect(parseInbound(noType)).toBeNull();
    expect(parseInbound({ data: { ...webhook().data, id: '' } })).toBeNull();
  });
});
