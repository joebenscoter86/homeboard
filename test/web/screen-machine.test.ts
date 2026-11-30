import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DisplayConfig, HomeboardBridge } from '@shared/types';
import { createScreenMachine, type MachineDeps } from '../../web/display/screenMachine';
import { makeState } from './display-fixtures';

const SEC = 1000;
const MIN = 60_000;
// Thursday 2026-10-22 in Los Angeles (PDT, UTC-7).
const MORNING = Date.parse('2026-10-22T14:42:00Z'); // 07:42
const NIGHT = Date.parse('2026-10-23T05:31:00Z'); // 22:31, a minute into the dark
const WAKE = Date.parse('2026-10-23T13:00:00Z'); // 06:00 the next morning

interface Setup {
  start: number;
  live?: boolean;
  bridge?: boolean;
  config?: DisplayConfig;
}

function setup({ start, live = true, bridge = true, config = makeState().config }: Setup) {
  const t = { now: start, live };
  const clock = { now: () => t.now, update() {}, isLive: () => t.live };
  const host = {
    setBrightness: vi.fn((_level: number) => true),
    goDark: vi.fn((_wakeAtMs: number) => true),
    getHealth: () => 'null',
    version: () => 'test',
  } satisfies HomeboardBridge;
  const deps: MachineDeps = { clock, config: () => config, kiosk: () => (bridge ? host : null) };
  const machine = createScreenMachine(deps);
  return {
    machine, host, t,
    /** Moves the clock on and looks again, as the timer does. */
    after(ms: number) {
      t.now += ms;
      return machine.evaluate();
    },
  };
}

afterEach(() => vi.restoreAllMocks());

/** Keeps a failure the machine reports out of the test output, and lets a test count the reports. */
const quietErrors = () => vi.spyOn(console, 'error').mockImplementation(() => {});

describe('screen machine: modes', () => {
  it('boots as Home by day, though nothing has been touched, and keeps to it for the usual time', () => {
    const { machine, after } = setup({ start: MORNING });
    expect(machine.snapshot()).toMatchObject({ mode: 'interactive', view: 'home' });
    expect(after(5 * MIN - SEC).mode).toBe('interactive');
    expect(after(SEC).mode).toBe('photos');
  });

  it('boots dark at night, not awake: a reload at 03:00 must not light the screen', () => {
    const { machine, host } = setup({ start: NIGHT });
    expect(machine.snapshot().mode).toBe('night-dark');
    machine.evaluate();
    expect(host.setBrightness).not.toHaveBeenCalledWith(40);
  });

  it('a clock stepped back after a touch does not hold the night light on: stamps ahead of now are now', () => {
    // 01:00; someone walks by; then a poll corrects the clock to 00:30, so the stamp is 30 min ahead.
    const { machine, host, t, after } = setup({ start: Date.parse('2026-10-23T08:00:00Z') });
    machine.presence();
    t.now -= 30 * MIN;
    expect(machine.evaluate().mode).toBe('night-wake');
    expect(after(59 * SEC).mode).toBe('night-wake');
    expect(after(2 * SEC).mode).toBe('night-dark'); // 60 s from the step, not from 30 min later
    expect(host.goDark).toHaveBeenCalledTimes(1);
  });

  it('a clock stepped back by day does not stop the photos or the return to Home either', () => {
    const { machine, t, after } = setup({ start: MORNING });
    machine.touch();
    t.now -= 3_600_000; // the boot stamp and the touch are an hour ahead of the clock
    machine.evaluate();
    machine.setView('week');
    expect(after(2 * MIN).view).toBe('home');
    expect(machine.snapshot().epoch).toBe(1);
    expect(after(3 * MIN).mode).toBe('photos');
  });

  it('a boot stamp ahead of the clock is clamped too', () => {
    const { machine, t, after } = setup({ start: MORNING });
    t.now -= 3_600_000;
    machine.evaluate();
    expect(after(5 * MIN).mode).toBe('photos');
  });

  it('goes to photos after 5 min without a touch or presence, and presence keeps it from that', () => {
    const { machine, after } = setup({ start: MORNING });
    machine.touch();
    after(4 * MIN);
    machine.presence();
    expect(after(4 * MIN).mode).toBe('interactive'); // 4 min since the sighting
    expect(after(MIN).mode).toBe('photos');
  });

  it('goes back to Home 2 min after the last touch, from any view', () => {
    const { machine, after } = setup({ start: MORNING });
    machine.touch();
    machine.setView('week');
    expect(after(2 * MIN - SEC).view).toBe('week');
    expect(after(SEC).view).toBe('home');
  });

  it('does not count a sighting as a touch for the view', () => {
    const { machine, after } = setup({ start: MORNING });
    machine.touch();
    machine.setView('month');
    after(MIN);
    machine.presence();
    expect(after(MIN).view).toBe('home');
  });

  it('wakes from photos on a touch, and says the touch was only a wake', () => {
    const { machine, after } = setup({ start: MORNING });
    after(6 * MIN);
    expect(machine.snapshot().mode).toBe('photos');

    expect(machine.touch()).toBe(true);
    expect(machine.snapshot()).toMatchObject({ mode: 'interactive', view: 'home' });
    expect(machine.touch()).toBe(false); // the next one is a real touch
  });

  it('wakes from photos when someone is seen', () => {
    const { machine, after } = setup({ start: MORNING });
    after(6 * MIN);
    machine.presence();
    expect(machine.snapshot().mode).toBe('interactive');
  });

  it('Photos button: the board at once, from any view', () => {
    // There is no "if there are photos": the machine is not told how many there are, and the board
    // shows the notes and the day without them.
    const { machine } = setup({ start: MORNING });
    machine.touch();
    machine.setView('week');
    machine.showPhotos();
    expect(machine.snapshot()).toMatchObject({ mode: 'photos', view: 'home' });
  });

  describe('the Photos button', () => {
    it('stays on photos through presence, since someone at the fridge just pressed it; a touch leaves', () => {
      const { machine, after } = setup({ start: MORNING });
      machine.touch();
      machine.showPhotos();
      expect(machine.snapshot().mode).toBe('photos');

      machine.presence();
      expect(machine.snapshot().mode).toBe('photos');
      expect(after(20 * MIN).mode).toBe('photos');
      machine.presence();
      expect(machine.snapshot().mode).toBe('photos');

      expect(machine.touch()).toBe(true); // a wake: it does not press what is under the finger
      expect(machine.snapshot().mode).toBe('interactive');
      // After that presence is back to its usual part, and the usual 5 min apply.
      machine.presence();
      expect(after(4 * MIN).mode).toBe('interactive');
    });

    it('is let go at nightfall: next morning it is the usual rules again', () => {
      const { machine, t, after } = setup({ start: MORNING });
      machine.showPhotos();
      after(NIGHT - MORNING); // into the dark, looking as the timer does
      expect(machine.snapshot().mode).toBe('night-dark');
      t.now = WAKE;
      machine.evaluate();
      machine.presence();
      expect(machine.snapshot().mode).toBe('interactive');
    });
  });

  it('night-wake after presence or touch at night, for 60 s, then dark again', () => {
    const { machine, after } = setup({ start: NIGHT });
    machine.presence();
    expect(machine.snapshot().mode).toBe('night-wake');
    expect(after(59 * SEC).mode).toBe('night-wake');
    expect(after(SEC).mode).toBe('night-dark');

    expect(machine.touch()).toBe(true); // a wake, so nothing under the finger is pressed
    expect(machine.snapshot().mode).toBe('night-wake');
  });

  describe('a tap on the night clock', () => {
    it('opens the board: the first touch only wakes the clock, the second opens the board', () => {
      const { machine, after } = setup({ start: NIGHT });
      expect(machine.touch()).toBe(true); // the dim clock, and nothing under the finger is pressed
      expect(machine.snapshot().mode).toBe('night-wake');
      after(5 * SEC);
      expect(machine.touch()).toBe(true); // the board now: the notes and tomorrow
      expect(machine.snapshot()).toMatchObject({ mode: 'photos', view: 'home' });
    });

    it('opens the board from a clock woken by someone walking up too', () => {
      const { machine } = setup({ start: NIGHT });
      machine.presence();
      machine.touch();
      expect(machine.snapshot().mode).toBe('photos');
    });

    it('keeps the board 2 min after the tap, then goes dark', () => {
      const { machine, host, after } = setup({ start: NIGHT });
      machine.touch();
      machine.touch();
      machine.presence(); // someone standing there reading it does not hold it open
      expect(after(2 * MIN - SEC).mode).toBe('photos');
      expect(after(SEC).mode).toBe('night-dark');
      expect(host.goDark).toHaveBeenCalledTimes(1);
    });

    it('opens Home with a touch on the board, as by day, and the touch presses nothing', () => {
      const { machine } = setup({ start: NIGHT });
      machine.touch();
      machine.touch();
      expect(machine.touch()).toBe(true);
      expect(machine.snapshot()).toMatchObject({ mode: 'interactive', view: 'home' });
    });

    it('keeps Home open while it is used, and goes dark 2 min after the last touch', () => {
      const { machine, host, after } = setup({ start: NIGHT });
      machine.touch();
      machine.touch();
      machine.touch();
      machine.setView('week');
      expect(after(90 * SEC)).toMatchObject({ mode: 'interactive', view: 'week' });
      machine.touch();
      expect(after(2 * MIN - SEC).mode).toBe('interactive');
      expect(after(SEC).mode).toBe('night-dark');
      expect(host.goDark).toHaveBeenCalledTimes(1); // the touches came first, so this is its only dark
    });

    it('needs the clock again after it has gone dark: one touch only wakes the clock', () => {
      const { machine, after } = setup({ start: NIGHT });
      machine.touch();
      machine.touch();
      after(2 * MIN);
      expect(machine.snapshot().mode).toBe('night-dark');
      machine.touch();
      expect(machine.snapshot().mode).toBe('night-wake');
    });

    it('lights the board and Home at the evening level, not the dim night level', () => {
      const { machine, host } = setup({ start: NIGHT });
      machine.touch();
      expect(host.setBrightness).toHaveBeenLastCalledWith(40);
      machine.touch();
      expect(host.setBrightness).toHaveBeenLastCalledWith(80);
      machine.touch();
      expect(host.setBrightness).toHaveBeenLastCalledWith(80);
    });

    it('lets the Photos button on Home show the board again, until 2 min after the last touch', () => {
      const { machine, after } = setup({ start: NIGHT });
      machine.touch();
      machine.touch();
      machine.touch();
      machine.showPhotos();
      expect(machine.snapshot().mode).toBe('photos');
      expect(after(2 * MIN - SEC).mode).toBe('photos');
      expect(after(SEC).mode).toBe('night-dark');
    });

    it('is over in the morning: by day the usual rules hold, and the night board is not pinned', () => {
      const { machine, t } = setup({ start: NIGHT });
      machine.touch();
      machine.touch();
      t.now = WAKE + 10 * MIN;
      expect(machine.evaluate().mode).toBe('photos');
      machine.presence(); // someone walking up ends the board, as on any morning
      expect(machine.snapshot().mode).toBe('interactive');
    });
  });

  it('is interactive by day again after the night, on Home', () => {
    const { machine, after } = setup({ start: NIGHT });
    machine.presence();
    after(WAKE - NIGHT);
    expect(machine.snapshot()).toMatchObject({ view: 'home' });
    expect(['interactive', 'photos']).toContain(machine.snapshot().mode);
  });

  describe('when the server clock is first heard', () => {
    // The cache is 3 hours old, and it is early afternoon: until the server speaks the clock is 3 hours behind.
    const TRUTH = Date.parse('2026-10-22T20:00:00Z'); // 13:00

    it('does not count a touch from before it as old', () => {
      const { machine, t } = setup({ start: TRUTH - 3 * 3_600_000, live: false });
      machine.touch();
      t.now = TRUTH;
      t.live = true; // the first answer: "now" jumps by 3 hours
      expect(machine.evaluate().mode).toBe('interactive');
      // ...and the usual 5 minutes run from there.
      t.now += 5 * MIN;
      expect(machine.evaluate().mode).toBe('photos');
    });

    it('starts the frame as Home from then, not as photos, though its boot was 3 hours back', () => {
      const { machine, t } = setup({ start: TRUTH - 3 * 3_600_000, live: false });
      t.now = TRUTH;
      t.live = true;
      expect(machine.evaluate().mode).toBe('interactive');
    });

    it('does not shift later answers: only the first is a jump from a guess', () => {
      const { machine, t } = setup({ start: TRUTH, live: true });
      machine.touch();
      t.now += 4 * MIN;
      machine.evaluate();
      t.now += MIN; // NTP or a poll moves the clock a little: still live, nothing re-dated
      expect(machine.evaluate().mode).toBe('photos');
    });
  });
});

describe('screen machine: back to Home', () => {
  it('starts Home afresh once, 2 min after a touch, so a person filter does not outlast the person', () => {
    const { machine, after } = setup({ start: MORNING });
    expect(machine.snapshot().epoch).toBe(0);
    machine.touch();
    expect(after(2 * MIN - SEC).epoch).toBe(0);
    expect(after(SEC).epoch).toBe(1);
    expect(after(MIN).epoch).toBe(1); // once, not at every look
  });

  it('does so after each time it is touched', () => {
    const { machine, after } = setup({ start: MORNING });
    machine.touch();
    after(2 * MIN);
    machine.touch();
    expect(machine.snapshot().epoch).toBe(1);
    expect(after(2 * MIN).epoch).toBe(2);
  });

  it('does not restart Home that is being touched', () => {
    const { machine, after } = setup({ start: MORNING });
    for (let i = 0; i < 5; i++) {
      machine.touch();
      after(MIN);
    }
    expect(machine.snapshot().epoch).toBe(0);
  });
});

describe('screen machine: the kiosk', () => {
  it('sets the day level, and says nothing more while it stays', () => {
    const { machine, host } = setup({ start: MORNING });
    machine.evaluate();
    machine.touch();
    machine.presence();
    machine.evaluate();
    expect(host.setBrightness.mock.calls).toEqual([[255]]);
  });

  it('dims in the evening, and again only when the level changes', () => {
    const { machine, host, after } = setup({ start: Date.parse('2026-10-23T03:58:00Z') }); // 20:58
    machine.evaluate();
    after(MIN);
    after(MIN); // 21:00
    after(MIN);
    after(10 * MIN);
    expect(host.setBrightness.mock.calls).toEqual([[255], [80]]);
  });

  it('goes dark once at 22:30, with the wake at 06:00', () => {
    const { machine, host, after } = setup({ start: Date.parse('2026-10-23T05:29:00Z') }); // 22:29
    machine.evaluate();
    after(MIN); // 22:30
    after(MIN);
    after(30 * MIN);
    expect(host.goDark.mock.calls).toEqual([[WAKE]]);
    expect(host.setBrightness.mock.calls).toEqual([[80]]);
  });

  it('wakes dim for a visitor, and goes dark again once, when it is over', () => {
    const { machine, host, after } = setup({ start: NIGHT });
    machine.evaluate();
    expect(host.goDark).toHaveBeenCalledTimes(1);

    machine.presence();
    machine.presence(); // more of the same
    expect(host.setBrightness.mock.calls).toEqual([[40]]);

    after(61 * SEC);
    after(10 * SEC);
    expect(host.goDark).toHaveBeenCalledTimes(2);
    expect(host.setBrightness).toHaveBeenCalledTimes(1);
  });

  it('makes no call at all for a dark it only guesses at, which the kiosk may already have dark, and goes dark at the first answer', () => {
    const { machine, host, t } = setup({ start: NIGHT, live: false });
    machine.evaluate();
    machine.evaluate();
    expect(machine.snapshot().mode).toBe('night-dark'); // the black page
    expect(host.goDark).not.toHaveBeenCalled();
    expect(host.setBrightness).not.toHaveBeenCalled();

    t.live = true; // the first answer
    machine.evaluate();
    machine.evaluate();
    expect(host.goDark.mock.calls).toEqual([[WAKE]]);
    expect(host.setBrightness).not.toHaveBeenCalled();
  });

  it('lowers what the page itself raised, when a clock it only guesses at says dark: it was not the kiosk who lit it', () => {
    // The Worker is out of reach since the afternoon, so the clock is a guess, and the page has dimmed to 80 by it.
    const { machine, host, t, after } = setup({ start: Date.parse('2026-10-23T04:30:00Z'), live: false }); // 21:30
    machine.evaluate();
    expect(host.setBrightness.mock.calls).toEqual([[80]]);
    after(61 * MIN); // 22:31
    after(10 * MIN);
    expect(machine.snapshot().mode).toBe('night-dark');
    expect(host.setBrightness.mock.calls).toEqual([[80], [1]]);
    expect(host.goDark).not.toHaveBeenCalled();

    t.live = true;
    machine.evaluate();
    expect(host.goDark).toHaveBeenCalledTimes(1);
  });

  it('wakes dim for a visitor before the server is heard, and lowers it again after, since that was the page', () => {
    const { machine, host, after } = setup({ start: NIGHT, live: false });
    machine.evaluate();
    machine.presence();
    expect(host.setBrightness.mock.calls).toEqual([[40]]);
    after(61 * SEC);
    expect(machine.snapshot().mode).toBe('night-dark');
    expect(host.setBrightness.mock.calls).toEqual([[40], [1]]);
  });

  it('goes back to the day level in the morning', () => {
    const { machine, host, after } = setup({ start: NIGHT });
    machine.evaluate();
    after(WAKE - NIGHT);
    expect(host.setBrightness.mock.calls.at(-1)).toEqual([255]);
  });

  it('works without a kiosk: the same screens, nothing to call', () => {
    const { machine, after } = setup({ start: NIGHT, bridge: false });
    expect(machine.evaluate().mode).toBe('night-dark');
    machine.presence();
    expect(machine.snapshot().mode).toBe('night-wake');
    expect(after(2 * MIN).mode).toBe('night-dark');
  });

  describe('when the kiosk refuses or fails', () => {
    it('falls back to the lowest level when goDark is refused, and asks again about once a minute, not at every look', () => {
      const errors = quietErrors();
      const { machine, host, after } = setup({ start: NIGHT });
      host.goDark.mockReturnValue(false);

      machine.evaluate();
      expect(host.goDark).toHaveBeenCalledTimes(1);
      expect(host.setBrightness.mock.calls).toEqual([[1]]); // not left at the 80 of the evening

      for (let i = 0; i < 20; i++) after(2 * SEC); // 40 s of looks
      expect(host.goDark).toHaveBeenCalledTimes(1);
      expect(host.setBrightness).toHaveBeenCalledTimes(1);

      after(21 * SEC); // a minute since the refusal
      expect(host.goDark).toHaveBeenCalledTimes(2);
      expect(host.setBrightness).toHaveBeenCalledTimes(1); // already at the lowest

      host.goDark.mockReturnValue(true); // the kiosk is better
      after(61 * SEC);
      expect(host.goDark).toHaveBeenCalledTimes(3);
      for (let i = 0; i < 40; i++) after(2 * SEC);
      expect(host.goDark).toHaveBeenCalledTimes(3); // and that is the end of it
      expect(errors).toHaveBeenCalledTimes(1); // said once, not at each refusal
    });

    it('does the same when goDark throws', () => {
      const errors = quietErrors();
      const { machine, host, after } = setup({ start: NIGHT });
      host.goDark.mockImplementation(() => { throw new Error('Java exception'); });

      machine.evaluate();
      expect(host.setBrightness.mock.calls).toEqual([[1]]);
      for (let i = 0; i < 20; i++) after(2 * SEC);
      expect(host.goDark).toHaveBeenCalledTimes(1);
      after(21 * SEC);
      expect(host.goDark).toHaveBeenCalledTimes(2);
      expect(errors).toHaveBeenCalledTimes(1);
      expect(String(errors.mock.calls[0])).toContain('goDark');
    });

    it('tries both again after a minute when the fall-back fails too', () => {
      quietErrors();
      const { machine, host, after } = setup({ start: NIGHT });
      host.goDark.mockReturnValue(false);
      host.setBrightness.mockReturnValue(false);

      machine.evaluate();
      for (let i = 0; i < 20; i++) after(2 * SEC);
      expect(host.goDark).toHaveBeenCalledTimes(1);
      expect(host.setBrightness).toHaveBeenCalledTimes(1);

      after(21 * SEC);
      expect(host.goDark).toHaveBeenCalledTimes(2);
      expect(host.setBrightness).toHaveBeenCalledTimes(2);
    });

    it('does not count a refused setBrightness as applied, and asks again about once a minute', () => {
      const errors = quietErrors();
      const { machine, host, after } = setup({ start: NIGHT });
      machine.evaluate(); // goDark
      // At 06:00 the kiosk refuses to light the screen.
      host.setBrightness.mockReturnValue(false);
      after(WAKE - NIGHT);
      expect(host.setBrightness.mock.calls).toEqual([[255]]);

      for (let i = 0; i < 20; i++) after(2 * SEC);
      expect(host.setBrightness).toHaveBeenCalledTimes(1);
      after(21 * SEC);
      expect(host.setBrightness).toHaveBeenCalledTimes(2);

      host.setBrightness.mockReturnValue(true);
      after(61 * SEC);
      expect(host.setBrightness).toHaveBeenCalledTimes(3);
      for (let i = 0; i < 40; i++) after(2 * SEC);
      expect(host.setBrightness).toHaveBeenCalledTimes(3);
      expect(errors).toHaveBeenCalledTimes(1);
    });

    it('does the same when setBrightness throws', () => {
      const errors = quietErrors();
      const { machine, host, after } = setup({ start: MORNING });
      host.setBrightness.mockImplementation(() => { throw new Error('Java exception'); });

      machine.evaluate();
      for (let i = 0; i < 20; i++) after(2 * SEC);
      expect(host.setBrightness).toHaveBeenCalledTimes(1);
      after(21 * SEC);
      expect(host.setBrightness).toHaveBeenCalledTimes(2);
      expect(errors).toHaveBeenCalledTimes(1);
      expect(String(errors.mock.calls[0])).toContain('setBrightness');
    });

    it('tries a level that is different at once, though the last one was refused', () => {
      quietErrors();
      const { machine, host, after } = setup({ start: Date.parse('2026-10-23T03:58:00Z') }); // 20:58
      host.setBrightness.mockReturnValueOnce(false);
      machine.evaluate(); // 255 refused
      after(2 * MIN); // 21:00: the level is now 80
      expect(host.setBrightness.mock.calls).toEqual([[255], [80]]);
    });

    it('says once for each way of failing', () => {
      const errors = quietErrors();
      const { machine, host, after } = setup({ start: MORNING });
      host.setBrightness.mockReturnValueOnce(false);
      machine.evaluate(); // refused
      host.setBrightness.mockImplementationOnce(() => { throw new Error('Java exception'); });
      after(61 * SEC); // threw
      after(61 * SEC); // fine
      expect(errors).toHaveBeenCalledTimes(2);
    });

    it('does nothing when the kiosk answers nothing: only a plain false is a refusal', () => {
      const errors = quietErrors();
      const { machine, host, after } = setup({ start: MORNING });
      host.setBrightness.mockReturnValue(undefined as unknown as boolean); // an older kiosk, with no answer
      machine.evaluate();
      after(5 * MIN);
      expect(host.setBrightness).toHaveBeenCalledTimes(1);
      expect(errors).not.toHaveBeenCalled();
    });

    it('asks again at once if the clock is stepped back past the failure, and not a minute late', () => {
      quietErrors();
      const { machine, host, t, after } = setup({ start: MORNING });
      host.setBrightness.mockReturnValue(false);
      machine.evaluate();
      t.now -= 3_600_000;
      after(61 * SEC);
      expect(host.setBrightness).toHaveBeenCalledTimes(2);
    });
  });

  it('follows a change of settings at the next look', () => {
    const config = makeState().config;
    const { machine, host } = setup({ start: MORNING, config });
    machine.evaluate();
    config.brightness = { ...config.brightness, day: 200 };
    machine.evaluate();
    expect(host.setBrightness.mock.calls).toEqual([[255], [200]]);
  });
});

describe('screen machine: pixel shift and subscribers', () => {
  it('moves the screen by a pixel at each new minute, and not within one', () => {
    const { machine, after } = setup({ start: MORNING });
    const first = machine.snapshot().shift;
    expect(after(30 * SEC).shift).toEqual(first);
    expect(after(30 * SEC).shift).not.toEqual(first);
  });

  it('tells subscribers when something changes, and only then', () => {
    const { machine, after } = setup({ start: MORNING });
    const seen = vi.fn();
    const stop = machine.subscribe(seen);

    machine.evaluate();
    expect(seen).not.toHaveBeenCalled();

    after(6 * MIN);
    expect(seen).toHaveBeenCalled();
    expect(seen.mock.calls.at(-1)![0]).toMatchObject({ mode: 'photos' });

    stop();
    seen.mockClear();
    machine.touch();
    expect(seen).not.toHaveBeenCalled();
  });
});
