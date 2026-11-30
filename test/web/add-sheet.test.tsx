// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DisplayState, Person } from '@shared/types';
import { MAX_DAYS_AHEAD, MAX_TITLE_CHARS } from '@shared/fridgeAdd';
import { DisplayContext } from '../../web/display/context';
import { Screen } from '../../web/display/Screen';
import css from '../../web/display/styles.css?raw';
import { AddSheet } from '../../web/display/views/AddSheet';
import type { HomeProps } from '../../web/display/views/Home';
import { makeState } from './display-fixtures';

const SEC = 1000;
const MIN = 60_000;
// Thursday 2026-10-22, 07:05 in Los Angeles (PDT, UTC-7).
const NOW = Date.parse('2026-10-22T14:05:00Z');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const alex: Person = { id: 'p1', name: 'Alex', initial: 'A', color: '#4fb3a9', sort: 0 };
const sam: Person = { id: 'p2', name: 'Sam', initial: 'S', color: '#f08a6c', sort: 1 };

let nowMs = NOW;
const clock = { now: () => nowMs, update() {}, isLive: () => true };
const pokeNow = vi.fn();
const poller = { start() {}, stop() {}, pokeNow, lastGoodAt: () => null };
const onClose = vi.fn();

interface Call { url: string; method?: string; body: Record<string, unknown> }
let calls: Call[];
let reply: (call: Call) => Response | Promise<Response>;
const created = () => new Response(JSON.stringify({ eventId: 'hbtest' }), { status: 201 });
const failure = (status: number, error: string) => new Response(JSON.stringify({ error }), { status });

const stateWith = (overrides: Partial<DisplayState> = {}): DisplayState => makeState({ people: [alex, sam], ...overrides });

function renderSheet(state: DisplayState = stateWith()) {
  return render(
    <DisplayContext.Provider value={{ state, clock, poller }}>
      <AddSheet onClose={onClose} />
    </DisplayContext.Provider>,
  );
}

const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;
const titleField = () => screen.getByRole('textbox', { name: 'Title' }) as HTMLInputElement;
const type = (text: string) => fireEvent.input(titleField(), { target: { value: text } });
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
/** Moves the server clock on and runs the timers that fall in that time. */
const advance = (ms: number) => act(async () => {
  nowMs += ms;
  await vi.advanceTimersByTimeAsync(ms);
});
const save = async () => {
  fireEvent.click(button('Save'));
  await settle();
};
const pressed = (name: string | RegExp) => button(name).getAttribute('aria-pressed') === 'true';
const alertText = () => screen.queryByRole('alert')?.textContent ?? null;
const body = (index = 0) => calls[index]!.body;
const row = (name: string) => within(screen.getByRole('group', { name })).getAllByRole('button').map((b) => b.textContent);

/** The first rule in the stylesheet for exactly this selector. */
const rule = (selector: string): string => {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(text)?.[1] ?? '';
};
const px = (block: string, property: string): number => Number(new RegExp(`(?:^|[\\s;])${property}:\\s*(\\d+(?:\\.\\d+)?)px`).exec(block)?.[1] ?? 0);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2021-01-01T00:00:00Z')); // the frame's own clock, wrong: the sheet must not read it
  nowMs = NOW;
  calls = [];
  reply = created;
  pokeNow.mockClear();
  onClose.mockClear();
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    // The screen's notes quick check runs beside the sheet; it is not one of the sheet's requests.
    if (url === '/api/display/notes-rev') return new Response(JSON.stringify({ rev: 1 }), { status: 200 });
    const call = { url, method: init.method, body: JSON.parse(String(init.body ?? 'null')) };
    calls.push(call);
    return reply(call);
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the Add sheet', () => {
  it('has a title field, day, time and who chips, and Save and Cancel', () => {
    renderSheet();

    expect(screen.getByRole('dialog', { name: 'Add to the family calendar' })).toBeTruthy();
    expect(row('Day')).toEqual(['Today', 'Tomorrow', 'Sat', 'Sun', 'Pick a date…']);
    expect(row('Time')).toEqual(['All day', 'Morning', 'Pick a time…']);
    expect(within(screen.getByRole('group', { name: 'Who' })).getAllByRole('button').map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'false']);
    expect(button('Alex')).toBeTruthy();
    expect(button('Sam')).toBeTruthy();
    expect(button('Save').disabled).toBe(false);
    expect(button('Cancel').disabled).toBe(false);
  });

  it('starts as Today, All day and nobody', () => {
    renderSheet();
    expect(pressed('Today')).toBe(true);
    expect(pressed('Tomorrow')).toBe(false);
    expect(pressed('All day')).toBe(true);
    expect(pressed('Morning')).toBe(false);
    expect(pressed('Alex')).toBe(false);
    expect(pressed('Sam')).toBe(false);
  });

  it('takes the title on the on-screen keyboard: focused, "done" key, no suggestions, 120 characters', () => {
    renderSheet();
    const field = titleField();
    expect(document.activeElement).toBe(field);
    expect(field.getAttribute('enterkeyhint')).toBe('done');
    expect(field.getAttribute('autocomplete')).toBe('off');
    expect(field.getAttribute('maxlength')).toBe(String(MAX_TITLE_CHARS));

    fireEvent.keyDown(field, { key: 'Enter' }); // "done" puts the keyboard away; it does not save
    expect(document.activeElement).not.toBe(field);
    expect(calls).toHaveLength(0);
  });

  it('chooses one day, one time, and any number of people', async () => {
    renderSheet();
    fireEvent.click(button('Sat'));
    expect(pressed('Sat')).toBe(true);
    expect(pressed('Today')).toBe(false);
    fireEvent.click(button('Alex'));
    fireEvent.click(button('Sam'));
    fireEvent.click(button('Alex')); // a second tap takes the person off
    expect(pressed('Alex')).toBe(false);
    expect(pressed('Sam')).toBe(true);

    type('Camping');
    await save();
    expect(body()).toMatchObject({ title: 'Camping', date: '2026-10-24', allDay: true, people: ['p2'] });
  });

  it('sends the title trimmed, Today, all day and the people in the household order', async () => {
    renderSheet();
    type('  Plumber visit  ');
    fireEvent.click(button('Sam'));
    fireEvent.click(button('Alex'));
    await save();

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ url: '/api/display/events', method: 'POST' });
    expect(body()).toEqual({
      idempotencyKey: expect.stringMatching(UUID), title: 'Plumber visit', date: '2026-10-22', allDay: true, people: ['p1', 'p2'],
    });
  });

  it('Cancel closes the sheet and sends nothing', async () => {
    renderSheet();
    type('Plumber visit');
    fireEvent.click(button('Cancel'));
    await settle();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(0);
    expect(pokeNow).not.toHaveBeenCalled();
  });
});

describe('Save', () => {
  it('double tap Save sends one request with one key', async () => {
    let answer!: (response: Response) => void;
    reply = () => new Promise<Response>((resolve) => { answer = resolve; });
    renderSheet();
    type('Plumber visit');
    fireEvent.click(button('Alex'));

    // Two taps in the same instant, as on a frame too slow to draw the first one's effect.
    const saveButton = button('Save');
    fireEvent.click(saveButton);
    fireEvent.click(saveButton);
    await settle();
    expect(calls).toHaveLength(1);
    expect(button('Saving…').disabled).toBe(true);
    expect(button('Cancel').disabled).toBe(true);

    // And a third while the request is still out.
    fireEvent.click(button('Saving…'));
    await settle();
    expect(calls).toHaveLength(1);

    answer(created());
    await settle();
    expect(calls).toHaveLength(1);
    expect(body().idempotencyKey).toMatch(UUID);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(pokeNow).toHaveBeenCalledTimes(1);
  });

  it('requires a title and a person', async () => {
    renderSheet();

    await save();
    expect(calls).toHaveLength(0);
    expect(alertText()).toMatch(/title/i);
    expect(alertText()).toMatch(/person/i);

    type('Plumber visit');
    expect(alertText()).not.toMatch(/title/i); // it follows what is typed
    expect(alertText()).toMatch(/person/i);
    await save();
    expect(calls).toHaveLength(0);

    fireEvent.click(button('Alex'));
    expect(alertText()).toBeNull();
    type('   '); // spaces are no title
    await save();
    expect(calls).toHaveLength(0);
    expect(alertText()).toMatch(/title/i);
    expect(alertText()).not.toMatch(/person/i);

    type('Plumber visit');
    await save();
    expect(calls).toHaveLength(1);
  });

  it('will not send a title of more than 120 characters, though the field stops at 120', async () => {
    renderSheet();
    fireEvent.click(button('Alex'));
    type('x'.repeat(MAX_TITLE_CHARS + 1));
    await save();
    expect(calls).toHaveLength(0);
    expect(alertText()).toMatch(String(MAX_TITLE_CHARS));

    type('😀'.repeat(MAX_TITLE_CHARS)); // 120 characters as people count them, 240 UTF-16 units
    await save();
    expect(calls).toHaveLength(1);
  });

  it('closes and asks for a new state when the event is made, or was already', async () => {
    reply = () => new Response(JSON.stringify({ eventId: 'hbtest' }), { status: 200 }); // this key was done before
    renderSheet();
    type('Plumber visit');
    fireEvent.click(button('Alex'));
    await save();

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(pokeNow).toHaveBeenCalledTimes(1);
    expect(alertText()).toBeNull();
  });

  it('gives each opening of the sheet its own key, and falls back to a random one where randomUUID is missing', async () => {
    const first = renderSheet();
    type('One');
    fireEvent.click(button('Alex'));
    await save();
    first.unmount();

    renderSheet();
    type('Two');
    fireEvent.click(button('Alex'));
    await save();
    expect(body(1).idempotencyKey).not.toBe(body(0).idempotencyKey);
    cleanup();

    const getRandomValues = crypto.getRandomValues.bind(crypto);
    vi.stubGlobal('crypto', { getRandomValues }); // a page that is not https
    renderSheet();
    type('Three');
    fireEvent.click(button('Alex'));
    await save();
    expect(calls).toHaveLength(3);
    expect(String(body(2).idempotencyKey)).toMatch(/^[0-9a-f]{32}$/);
    expect(body(2).idempotencyKey).not.toBe(body(1).idempotencyKey);
  });
});

describe('when saving fails', () => {
  it('error keeps the input', async () => {
    reply = () => failure(502, 'Could not add the event to Google Calendar');
    renderSheet();
    type('Plumber visit');
    fireEvent.click(button('Tomorrow'));
    fireEvent.click(button('Morning'));
    fireEvent.click(button('Sam'));
    await save();

    expect(alertText()).toBe('Could not add the event to Google Calendar');
    expect(titleField().value).toBe('Plumber visit');
    expect(pressed('Tomorrow')).toBe(true);
    expect(pressed('Morning')).toBe(true);
    expect(pressed('Sam')).toBe(true);
    expect(button('Save').disabled).toBe(false);
    expect(button('Cancel').disabled).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
    expect(pokeNow).not.toHaveBeenCalled();

    // The next Save is the same add again: the same key, so it cannot make a second event.
    reply = created;
    await save();
    expect(calls).toHaveLength(2);
    expect(body(1)).toEqual(body(0));
    expect(alertText()).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it.each([
    [400, 'title is required'],
    [409, 'The filming calendar is not writable'],
    [500, 'No writable Family calendar is configured'],
    [502, 'Could not add the event to Google Calendar'],
  ])('shows what the server said for a %i', async (status, error) => {
    reply = () => failure(status, error);
    renderSheet();
    type('Plumber visit');
    fireEvent.click(button('Alex'));
    await save();

    expect(alertText()).toBe(error);
    expect(titleField().value).toBe('Plumber visit');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('says so in its own words when the network fails or the answer is not an error message', async () => {
    reply = () => { throw new TypeError('Failed to fetch'); };
    renderSheet();
    type('Plumber visit');
    fireEvent.click(button('Alex'));
    await save();
    expect(alertText()).toMatch(/reach Homeboard/i);
    expect(titleField().value).toBe('Plumber visit');
    expect(button('Save').disabled).toBe(false);

    reply = () => new Response('<html>Bad gateway</html>', { status: 502 });
    await save();
    expect(alertText()).toMatch(/502/);
    expect(alertText()).not.toMatch(/html/i);
    expect(calls.map((c) => c.body.idempotencyKey)).toEqual([body(0).idempotencyKey, body(0).idempotencyKey]);
  });

  it('gives up on a request that never answers, and keeps the input', async () => {
    reply = () => new Promise<Response>(() => {}); // the Wi-Fi dropped
    renderSheet();
    type('Plumber visit');
    fireEvent.click(button('Alex'));
    await save();
    expect(button('Saving…').disabled).toBe(true);

    await advance(25 * SEC);
    expect(alertText()).toMatch(/reach Homeboard/i);
    expect(titleField().value).toBe('Plumber visit');
    expect(button('Save').disabled).toBe(false);
  });

  it('tries again once, with the same key, when the server is still working on it', async () => {
    const answers = [failure(409, 'in progress'), created()];
    reply = () => answers.shift()!;
    renderSheet();
    type('Plumber visit');
    fireEvent.click(button('Alex'));
    await save();

    expect(calls).toHaveLength(1);
    expect(alertText()).toBeNull(); // nothing to tell yet
    expect(button('Saving…').disabled).toBe(true);
    await advance(1_500);
    expect(calls).toHaveLength(1);
    await advance(1_000);
    expect(calls).toHaveLength(2);
    expect(body(1)).toEqual(body(0));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(pokeNow).toHaveBeenCalledTimes(1);
  });

  it('does not try a third time: it says it is still saving and leaves Save to the person', async () => {
    reply = () => failure(409, 'in progress');
    renderSheet();
    type('Plumber visit');
    fireEvent.click(button('Alex'));
    await save();
    await advance(10 * SEC);

    expect(calls).toHaveLength(2);
    expect(alertText()).toMatch(/still/i);
    expect(titleField().value).toBe('Plumber visit');
    expect(button('Save').disabled).toBe(false);
    expect(onClose).not.toHaveBeenCalled();

    reply = created; // a Save later is the same key again, and now it is done
    await save();
    expect(calls).toHaveLength(3);
    expect(body(2).idempotencyKey).toBe(body(0).idempotencyKey);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('the day', () => {
  it('Tomorrow resolves from server time not device time', async () => {
    // 23:30 on Thursday in Los Angeles: it is already Friday in UTC, and the frame's own clock says 2021.
    nowMs = Date.parse('2026-10-23T06:30:00Z');
    expect(new Date().getUTCFullYear()).toBe(2021);
    renderSheet();
    expect(row('Day')).toEqual(['Today', 'Tomorrow', 'Sat', 'Sun', 'Pick a date…']);

    fireEvent.click(button('Alex'));
    type('Late one');
    fireEvent.click(button('Tomorrow'));
    await save();
    expect(body().date).toBe('2026-10-23');
    cleanup();

    renderSheet();
    fireEvent.click(button('Alex'));
    type('Late one');
    await save(); // Today, as it starts
    expect(body(1).date).toBe('2026-10-22');
  });

  it('names the two days after Tomorrow by their weekday', () => {
    nowMs = Date.parse('2026-10-23T20:00:00Z'); // Friday
    renderSheet();
    expect(row('Day')).toEqual(['Today', 'Tomorrow', 'Sun', 'Mon', 'Pick a date…']);
  });

  it('keeps Today meaning today when the sheet is left open over midnight', async () => {
    nowMs = Date.parse('2026-10-23T06:50:00Z'); // 23:50 Thursday
    renderSheet();
    fireEvent.click(button('Alex'));
    type('Plumber visit');
    await advance(20 * MIN); // 00:10 Friday

    expect(row('Day')).toEqual(['Today', 'Tomorrow', 'Sun', 'Mon', 'Pick a date…']);
    expect(pressed('Today')).toBe(true);
    await save();
    expect(body().date).toBe('2026-10-23');
  });

  describe('Pick a date…', () => {
    const day = (date: string) => button(new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' }).format(Date.parse(`${date}T12:00:00Z`)));
    const cells = () => within(screen.getByRole('group', { name: 'Days' })).getAllByRole('button') as HTMLButtonElement[];

    it('shows six weeks from the week of today, with the days before today and past the limit out of reach', () => {
      renderSheet();
      fireEvent.click(button('Pick a date…'));

      expect(screen.getByRole('dialog', { name: 'Pick a day' })).toBeTruthy();
      expect(cells()).toHaveLength(42);
      // Sunday 18 October, the week of Thursday the 22nd, to Saturday 28 November.
      expect(cells()[0]!.getAttribute('aria-label')).toBe('Sunday, October 18');
      expect(cells().at(-1)!.getAttribute('aria-label')).toBe('Saturday, November 28');
      expect(cells().filter((c) => c.disabled).map((c) => c.textContent)).toEqual(['18', '19', '20', '21']);
      expect(day('2026-10-22').getAttribute('aria-current')).toBe('date');
      expect(day('2026-11-01').textContent).toBe('Nov 1');
      expect(button('Earlier').disabled).toBe(true);
    });

    it('puts the day chosen on the chip and sends it', async () => {
      renderSheet();
      fireEvent.click(button('Alex'));
      type('Dentist');
      fireEvent.click(button('Pick a date…'));
      fireEvent.click(day('2026-11-09'));

      expect(screen.queryByRole('dialog', { name: 'Pick a day' })).toBeNull();
      expect(titleField().value).toBe('Dentist'); // what was typed is still there
      expect(pressed('Mon, Nov 9')).toBe(true);
      expect(pressed('Today')).toBe(false);

      await save();
      expect(body()).toMatchObject({ title: 'Dentist', date: '2026-11-09', allDay: true });
    });

    it('lets a day that has a chip of its own go back to the chip', () => {
      renderSheet();
      fireEvent.click(button('Pick a date…'));
      fireEvent.click(day('2026-10-24'));
      expect(pressed('Sat')).toBe(true);
      expect(button('Pick a date…')).toBeTruthy();
    });

    it('goes on in steps of six weeks to the last day the server takes, and no further', async () => {
      renderSheet();
      fireEvent.click(button('Alex'));
      type('Next year');
      fireEvent.click(button('Pick a date…'));
      let pages = 0;
      while (!button('Later').disabled) {
        fireEvent.click(button('Later'));
        pages += 1;
      }

      const last = new Date(NOW);
      last.setUTCDate(last.getUTCDate() + MAX_DAYS_AHEAD);
      const lastDate = '2027-10-22'; // 365 days after 2026-10-22
      expect(last.toISOString().slice(0, 10)).toBe(lastDate);
      expect(pages).toBe(8);
      expect(day(lastDate).disabled).toBe(false);
      expect(day('2027-10-23').disabled).toBe(true);
      expect(cells().filter((c) => !c.disabled).at(-1)!.getAttribute('aria-label')).toBe('Friday, October 22');

      fireEvent.click(button('Earlier'));
      expect(button('Later').disabled).toBe(false);
      fireEvent.click(button('Later'));
      fireEvent.click(day(lastDate));
      await save();
      expect(body().date).toBe(lastDate);
    });

    it('reads today from the server clock and the household zone', () => {
      nowMs = Date.parse('2026-10-23T06:30:00Z'); // still Thursday 22nd in Los Angeles
      renderSheet();
      fireEvent.click(button('Pick a date…'));
      expect(cells().filter((c) => c.disabled).map((c) => c.textContent)).toEqual(['18', '19', '20', '21']);
    });

    it('Back leaves what was chosen as it was', () => {
      renderSheet();
      fireEvent.click(button('Tomorrow'));
      fireEvent.click(button('Pick a date…'));
      fireEvent.click(button('Back'));
      expect(screen.queryByRole('dialog', { name: 'Pick a day' })).toBeNull();
      expect(pressed('Tomorrow')).toBe(true);
    });
  });
});

describe('the time', () => {
  it('Morning sends 09:00', async () => {
    renderSheet();
    fireEvent.click(button('Alex'));
    type('Car in for service');
    fireEvent.click(button('Morning'));
    expect(pressed('Morning')).toBe(true);
    expect(pressed('All day')).toBe(false);
    await save();

    expect(body()).toMatchObject({ title: 'Car in for service', date: '2026-10-22', allDay: false, startTime: '09:00', people: ['p1'] });
    expect(body()).not.toHaveProperty('durationMin'); // the server's default is the length
  });

  it('All day sends no time', async () => {
    renderSheet();
    fireEvent.click(button('Alex'));
    type('Camping');
    fireEvent.click(button('Morning'));
    fireEvent.click(button('All day'));
    await save();
    expect(body().allDay).toBe(true);
    expect(body()).not.toHaveProperty('startTime');
  });

  describe('Pick a time…', () => {
    const hour = (n: number) => button(`${n} o'clock`);
    const choose = (n: number, minutes: string, period: 'AM' | 'PM') => {
      fireEvent.click(hour(n));
      fireEvent.click(button(minutes));
      fireEvent.click(button(period));
    };

    it('starts at 9:00am, in 15-minute steps', () => {
      renderSheet();
      fireEvent.click(button('Pick a time…'));

      expect(screen.getByRole('dialog', { name: 'Pick a time' })).toBeTruthy();
      expect(within(screen.getByRole('group', { name: 'Hour' })).getAllByRole('button').map((b) => b.textContent)).toEqual(
        ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12'],
      );
      expect(within(screen.getByRole('group', { name: 'Minutes' })).getAllByRole('button').map((b) => b.textContent)).toEqual([':00', ':15', ':30', ':45']);
      expect(button("9 o'clock").getAttribute('aria-pressed')).toBe('true');
      expect(button(':00').getAttribute('aria-pressed')).toBe('true');
      expect(button('AM').getAttribute('aria-pressed')).toBe('true');
      expect(button('Set 9:00am')).toBeTruthy();
    });

    it('sets the time on the chip and sends it', async () => {
      renderSheet();
      fireEvent.click(button('Alex'));
      type('Dentist');
      fireEvent.click(button('Pick a time…'));
      choose(3, ':15', 'PM');
      expect(button('Set 3:15pm')).toBeTruthy();
      fireEvent.click(button('Set 3:15pm'));

      expect(screen.queryByRole('dialog', { name: 'Pick a time' })).toBeNull();
      expect(titleField().value).toBe('Dentist');
      expect(pressed('3:15pm')).toBe(true);
      expect(pressed('All day')).toBe(false);
      expect(pressed('Morning')).toBe(false);

      await save();
      expect(body()).toMatchObject({ allDay: false, startTime: '15:15' });
    });

    it.each([
      [12, ':00', 'AM', '00:00'],
      [12, ':30', 'PM', '12:30'],
      [1, ':45', 'AM', '01:45'],
      [11, ':45', 'PM', '23:45'],
      [9, ':00', 'PM', '21:00'],
    ] as const)('%i%s %s is %s', async (n, minutes, period, expected) => {
      renderSheet();
      fireEvent.click(button('Alex'));
      type('Event');
      fireEvent.click(button('Pick a time…'));
      choose(n, minutes, period);
      fireEvent.click(screen.getByRole('button', { name: /^Set / }));
      await save();
      expect(body().startTime).toBe(expected);
    });

    it('opens on the time already chosen, and Back leaves it', () => {
      renderSheet();
      fireEvent.click(button('Pick a time…'));
      choose(4, ':45', 'PM');
      fireEvent.click(button('Set 4:45pm'));

      fireEvent.click(button('4:45pm'));
      expect(button("4 o'clock").getAttribute('aria-pressed')).toBe('true');
      expect(button(':45').getAttribute('aria-pressed')).toBe('true');
      expect(button('PM').getAttribute('aria-pressed')).toBe('true');
      choose(6, ':00', 'AM');
      fireEvent.click(button('Back'));

      expect(pressed('4:45pm')).toBe(true);
    });

    it('9:00am picked here is the Morning chip', () => {
      renderSheet();
      fireEvent.click(button('Pick a time…'));
      fireEvent.click(button('Set 9:00am'));
      expect(pressed('Morning')).toBe(true);
      expect(button('Pick a time…')).toBeTruthy();
    });
  });
});

describe('on the fridge', () => {
  const home = ({ onAdd }: HomeProps) => (
    <main class="stand-in">
      <button type="button" onClick={onAdd}>Open Add</button>
    </main>
  );
  const root = () => document.querySelector('.screen')!;
  const mode = () => ['interactive', 'photos', 'night-dark', 'night-wake'].find((m) => root().classList.contains(m));
  const view = () => document.querySelector('.shifter')!.getAttribute('data-view');
  const touch = (target: Element) => act(() => { fireEvent.pointerDown(target); });
  const press = (target: Element) => { touch(target); fireEvent.click(target); };

  const renderScreen = (state: DisplayState = stateWith({ photos: [{ id: 'a', url: '/api/display/photos/a', caption: null, width: 1280, height: 800 }] })) =>
    render(
      <DisplayContext.Provider value={{ state, clock, poller }}>
        <Screen Home={home} />
      </DisplayContext.Provider>,
    );
  const open = () => press(button('Open Add'));

  beforeEach(() => { window.Homeboard = { setBrightness: () => true, goDark: () => true, getHealth: () => 'null', version: () => 'test' }; });
  afterEach(() => { delete window.Homeboard; });

  it('opens over Home from + Add, and Cancel goes back to Home', () => {
    renderScreen();
    open();
    expect(view()).toBe('add');
    expect(document.querySelector('.stand-in')).not.toBeNull(); // Home stays behind the sheet
    expect(screen.getByRole('dialog', { name: 'Add to the family calendar' })).toBeTruthy();

    press(button('Cancel'));
    expect(view()).toBe('home');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closes on a good save, asks for a new state, and the next opening starts empty', async () => {
    renderScreen();
    open();
    press(titleField());
    type('Plumber visit');
    press(button('Alex'));
    press(button('Save'));
    await settle();

    expect(view()).toBe('home');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(pokeNow).toHaveBeenCalledTimes(1);

    open();
    expect(titleField().value).toBe('');
    expect(pressed('Alex')).toBe(false);
    press(button('Alex'));
    type('Another');
    press(button('Save'));
    await settle();
    expect(calls).toHaveLength(2);
    expect(body(1).idempotencyKey).not.toBe(body(0).idempotencyKey);
  });

  it('goes back to Home after 2 min without a touch, as every view does', async () => {
    renderScreen();
    open();
    await advance(MIN);
    expect(view()).toBe('add');
    await advance(MIN + 2 * SEC);
    expect(view()).toBe('home');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each([
    ['keydown', (el: Element) => fireEvent.keyDown(el, { key: 'a' })],
    ['input', (el: Element) => fireEvent.input(el, { target: { value: 'a' } })],
    ['focusin', (el: Element) => fireEvent.focusIn(el)],
  ] as const)('%s counts as a touch: typing keeps the sheet past 2 min and out of photo mode', async (_name, act1) => {
    renderScreen();
    open();
    for (let i = 0; i < 7; i++) {
      await advance(MIN);
      act1(titleField());
    }

    expect(view()).toBe('add');
    expect(mode()).toBe('interactive'); // 7 minutes: photo mode would have come at 5
    expect(screen.getByRole('dialog', { name: 'Add to the family calendar' })).toBeTruthy();

    await advance(2 * MIN + 2 * SEC); // and it ends 2 min after the last key
    expect(view()).toBe('home');
  });

  it('a save that finishes after the sheet is gone throws nothing, and still asks for the new state', async () => {
    let answer!: (response: Response) => void;
    reply = () => new Promise<Response>((resolve) => { answer = resolve; });
    const { unmount } = renderScreen();
    open();
    type('Plumber visit');
    press(button('Alex'));
    press(button('Save'));
    await settle();
    unmount();

    answer(created());
    await settle();
    expect(pokeNow).toHaveBeenCalledTimes(1);
  });
});

describe('the sheet stylesheet', () => {
  it('keeps every touch target at 56px or more', () => {
    for (const selector of ['.add-opt', '.add-day', '.add-action']) {
      expect(px(rule(selector), 'height'), selector).toBeGreaterThanOrEqual(56);
    }
    expect(px(rule('.add-field'), 'height')).toBeGreaterThanOrEqual(56);
  });

  it('selects the time and who chips as pressed, not by a class a click has to set', () => {
    expect(css).toMatch(/\.add-opt\[aria-pressed="true"\]/);
  });
});
