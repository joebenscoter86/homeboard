import { describe, expect, it } from 'vitest';
import { createApp } from '../src/worker';
import type { Env } from '../src/env';

describe('GET /api/health', () => {
  it('returns ok and the app version from env', async () => {
    const env = { APP_VERSION: '0.1.0' } as unknown as Env;
    const res = await createApp().request('/api/health', {}, env);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, version: '0.1.0' });
  });
});
