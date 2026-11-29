// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DARK_STRATEGIES, PIR_STATES } from '@shared/kiosk';
import type { HomeboardBridge, KioskHealth } from '@shared/types';
import { bridge, onPresence, readKioskHealth } from '../../web/display/bridge';

const GOOD: KioskHealth = {
  socTempC: 48.5, freeMemMb: 312, uptimeS: 86_400, kioskVersion: '0.3.0', pir: 'ok', darkStrategy: 'backlight-root',
};

/** Installs `window.Homeboard` with a getHealth that answers `text` (or throws, if it is an Error). */
function installBridge(text: string | Error): HomeboardBridge {
  const fake: HomeboardBridge = {
    setBrightness: vi.fn(() => true),
    goDark: vi.fn(() => true),
    getHealth: vi.fn(() => {
      if (text instanceof Error) throw text;
      return text;
    }),
    version: vi.fn(() => '0.3.0'),
  };
  window.Homeboard = fake;
  return fake;
}

afterEach(() => {
  delete window.Homeboard;
});

describe('bridge', () => {
  it('bridge null in desktop', () => {
    expect(bridge()).toBeNull();
    expect(readKioskHealth()).toBeNull();
  });

  it('is the injected object when the kiosk is there', () => {
    const fake = installBridge(JSON.stringify(GOOD));
    expect(bridge()).toBe(fake);
  });

  it('ignores a Homeboard that is not an object', () => {
    (window as unknown as { Homeboard: unknown }).Homeboard = 'nope';
    expect(bridge()).toBeNull();
  });
});

describe('readKioskHealth', () => {
  it('reads the health the kiosk reports', () => {
    installBridge(JSON.stringify(GOOD));
    expect(readKioskHealth()).toEqual(GOOD);
  });

  it('readKioskHealth tolerates bad json', () => {
    for (const text of ['', 'not json', '{"socTempC":', 'null', '[]', '"text"', '42']) {
      installBridge(text);
      expect(readKioskHealth(), JSON.stringify(text)).toBeNull();
    }
  });

  it('tolerates getHealth throwing', () => {
    installBridge(new Error('Java exception'));
    expect(readKioskHealth()).toBeNull();
  });

  it('fills null for a missing socTempC: Android org.json drops a null key, and the server needs the key', () => {
    const { socTempC: _dropped, ...withoutTemp } = GOOD;
    installBridge(JSON.stringify(withoutTemp));

    const health = readKioskHealth();

    expect(health).toEqual({ ...GOOD, socTempC: null });
    expect(Object.hasOwn(health!, 'socTempC')).toBe(true);
  });

  it('keeps a null socTempC, and turns a temperature that is not a number into null', () => {
    installBridge(JSON.stringify({ ...GOOD, socTempC: null }));
    expect(readKioskHealth()?.socTempC).toBeNull();
    installBridge(JSON.stringify({ ...GOOD, socTempC: 'hot' }));
    expect(readKioskHealth()?.socTempC).toBeNull();
  });

  it('is null when a field the server requires is missing or off the contract, so the beat still lands without the kiosk part', () => {
    const broken: Record<string, unknown>[] = [
      { ...GOOD, freeMemMb: undefined },
      { ...GOOD, uptimeS: '5' },
      { ...GOOD, kioskVersion: 3 },
      { ...GOOD, pir: 'maybe' },
      { ...GOOD, darkStrategy: 'lights-off' },
      { ...GOOD, freeMemMb: null },
    ];
    for (const body of broken) {
      installBridge(JSON.stringify(body));
      expect(readKioskHealth(), JSON.stringify(body)).toBeNull();
    }
  });

  it('accepts every pir and darkStrategy the shared list names, as the Worker does', () => {
    for (const pir of PIR_STATES) {
      installBridge(JSON.stringify({ ...GOOD, pir }));
      expect(readKioskHealth()?.pir).toBe(pir);
    }
    for (const darkStrategy of DARK_STRATEGIES) {
      installBridge(JSON.stringify({ ...GOOD, darkStrategy }));
      expect(readKioskHealth()?.darkStrategy).toBe(darkStrategy);
    }
  });

  it('keeps only the contract fields', () => {
    installBridge(JSON.stringify({ ...GOOD, extra: 'x' }));
    expect(readKioskHealth()).toEqual(GOOD);
  });
});

describe('onPresence', () => {
  const fire = (detail?: unknown) => window.dispatchEvent(new CustomEvent('homeboard:presence', { detail }));

  it('hands the callback the time the kiosk stamped on the event', () => {
    const cb = vi.fn();
    const stop = onPresence(cb);
    fire({ at: 1_700_000_000_000 });
    expect(cb).toHaveBeenCalledWith(1_700_000_000_000);
    stop();
  });

  it('uses the time of arrival if the event carries none', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-22T14:00:00Z'));
    const cb = vi.fn();
    const stop = onPresence(cb);
    fire();
    fire({ at: 'yesterday' });
    expect(cb).toHaveBeenNthCalledWith(1, Date.parse('2026-10-22T14:00:00Z'));
    expect(cb).toHaveBeenNthCalledWith(2, Date.parse('2026-10-22T14:00:00Z'));
    stop();
    vi.useRealTimers();
  });

  it('stops listening when the returned function is called', () => {
    const cb = vi.fn();
    const stop = onPresence(cb);
    stop();
    fire({ at: 1 });
    expect(cb).not.toHaveBeenCalled();
  });
});
