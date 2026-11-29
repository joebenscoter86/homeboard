// The Add sheet: a title, a day, a time and who it is for, over Home (docs/mockups/add.png). It adds an
// event to the Family calendar and nothing else: no edit, no delete. A laggy frame can double-tap Save,
// so each opening of the sheet has one idempotency key that every try of it sends, and Save is shut
// while a request is out. The date and time pickers take the sheet's place while they are open; the
// on-screen keyboard is the system's, which covers the lower part of the page, so the sheet sits above it.
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { localDate } from '@time/tz';
import { useDisplay } from '../context';
import { guarded } from '../guarded';
import { columnDate, dayTitle, inkFor } from '../logic/format';
import {
  choiceFor, dateLabel, dateOf, dayChips, fromTime, lastPickerPage, MINUTE_STEPS, MORNING, pickerPageOf, pickerWeeks,
  problem, timeLabel, toTime, type Clock12, type DayChoice,
} from '../logic/addEvent';
import { saveAdd, type AddRequest } from '../saveAdd';
import { useServerNow } from '../useServerNow';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const HOURS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

/**
 * A key for one opening of the sheet. `randomUUID` is only there on a page served over https; one
 * that is not (a dev server on the LAN) gets 128 random bits as hex, which the Worker takes as well.
 */
function newKey(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

const pressed = (on: boolean) => (on ? 'true' : 'false');

/** The dark around the sheet, which does not close it: a stray tap must not cost a title typed with one finger. */
function Frame({ label, children }: { label: string; children: ComponentChildren }) {
  return (
    <div class="add-scrim">
      <section class="add-sheet" role="dialog" aria-modal="true" aria-label={label}>{children}</section>
    </div>
  );
}

/** Six weeks of days from today, and the buttons to page on through the year the Worker takes. */
function DayPicker({ today, selected, onPick, onBack }: { today: string; selected: string; onPick(date: string): void; onBack(): void }) {
  const last = lastPickerPage(today);
  const [page, setPage] = useState(() => Math.min(pickerPageOf(today, selected), last));
  const weeks = pickerWeeks(today, page);
  const first = weeks[0]![0]!.date;
  const end = weeks[weeks.length - 1]![6]!.date;
  return (
    <Frame label="Pick a day">
      <header class="add-head">
        <div>
          <h2>Pick a day</h2>
          <p class="add-range">{`${columnDate(first, false)} – ${columnDate(end, false)}`}</p>
        </div>
        <div class="add-actions">
          <button type="button" class="add-action" disabled={page === 0} onClick={() => guarded(() => setPage(page - 1))}>Earlier</button>
          <button type="button" class="add-action" disabled={page >= last} onClick={() => guarded(() => setPage(page + 1))}>Later</button>
          <button type="button" class="add-action primary" onClick={() => guarded(onBack)}>Back</button>
        </div>
      </header>
      <div class="add-dow" aria-hidden="true">
        {WEEKDAYS.map((name) => <span key={name}>{name}</span>)}
      </div>
      <div class="add-days" role="group" aria-label="Days">
        {weeks.flat().map((cell) => (
          <button
            key={cell.date}
            type="button"
            class="add-day"
            aria-label={dayTitle(cell.date)}
            aria-pressed={pressed(cell.date === selected)}
            aria-current={cell.isToday ? 'date' : undefined}
            disabled={!cell.enabled}
            onClick={() => guarded(() => onPick(cell.date))}
          >
            {cell.text}
          </button>
        ))}
      </div>
    </Frame>
  );
}

/** An hour, a minute in quarters and am or pm; it changes nothing until Set. */
function TimePicker({ initial, onSet, onBack }: { initial: string; onSet(time: string): void; onBack(): void }) {
  const [clock, setClock] = useState<Clock12>(() => fromTime(initial));
  const time = toTime(clock);
  return (
    <Frame label="Pick a time">
      <header class="add-head">
        <h2>Pick a time</h2>
        <div class="add-actions">
          <button type="button" class="add-action" onClick={() => guarded(onBack)}>Back</button>
          <button type="button" class="add-action primary" onClick={() => guarded(() => onSet(time))}>{`Set ${timeLabel(time)}`}</button>
        </div>
      </header>
      <div class="add-label" aria-hidden="true">Hour</div>
      <div class="add-opts add-hours" role="group" aria-label="Hour">
        {HOURS.map((hour) => (
          <button
            key={hour}
            type="button"
            class="add-opt"
            aria-label={`${hour} o'clock`}
            aria-pressed={pressed(clock.hour === hour)}
            onClick={() => setClock({ ...clock, hour })}
          >
            {hour}
          </button>
        ))}
      </div>
      <div class="add-label" aria-hidden="true">Minutes</div>
      <div class="add-opts" role="group" aria-label="Minutes">
        {MINUTE_STEPS.map((minute) => (
          <button
            key={minute}
            type="button"
            class="add-opt"
            aria-pressed={pressed(clock.minute === minute)}
            onClick={() => setClock({ ...clock, minute })}
          >
            {`:${String(minute).padStart(2, '0')}`}
          </button>
        ))}
      </div>
      <div class="add-opts" role="group" aria-label="AM or PM">
        {[false, true].map((pm) => (
          <button key={String(pm)} type="button" class="add-opt" aria-pressed={pressed(clock.pm === pm)} onClick={() => setClock({ ...clock, pm })}>
            {pm ? 'PM' : 'AM'}
          </button>
        ))}
      </div>
    </Frame>
  );
}

export function AddSheet({ onClose }: { onClose(): void }) {
  const { state, clock, poller } = useDisplay();
  const nowMs = useServerNow(clock); // the day chips move on at midnight
  const tz = state.config.timezone;
  const today = localDate(nowMs, tz);

  const [key] = useState(newKey);
  const [title, setTitle] = useState('');
  const [day, setDay] = useState<DayChoice>({ offset: 0 });
  /** `HH:MM`, or null for all day. */
  const [time, setTime] = useState<string | null>(null);
  const [people, setPeople] = useState<ReadonlySet<string>>(() => new Set());
  const [picker, setPicker] = useState<'day' | 'time' | null>(null);
  // Set by a Save with something missing: from then on the sheet says what is missing, as it is typed.
  const [checked, setChecked] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  // Read straight away, where `saving` only changes at the next draw: a second tap in the same instant gets here too.
  const busy = useRef(false);
  const alive = useRef(true);

  useEffect(() => {
    field.current?.focus();
    return () => {
      alive.current = false;
    };
  }, []);

  // A person who has gone from the state since they were chosen (Filming mode) is not sent.
  const chosen = state.people.filter((person) => people.has(person.id)).map((person) => person.id);
  const missing = checked ? problem(title, chosen.length) : null;

  async function save(): Promise<void> {
    if (busy.current) return;
    if (problem(title, chosen.length) !== null) {
      setChecked(true);
      return;
    }
    const request: AddRequest = {
      idempotencyKey: key,
      title: title.trim(),
      // Today as it is now, not as the sheet was last drawn.
      date: dateOf(day, localDate(clock.now(), tz)),
      allDay: time === null,
      ...(time === null ? {} : { startTime: time }),
      people: chosen,
    };
    busy.current = true;
    setSaving(true);
    setFailure(null);
    let result;
    try {
      result = await saveAdd(request);
    } finally {
      busy.current = false;
    }
    // The event is made whether or not the sheet is still there to say so.
    if (result.ok) poller.pokeNow();
    if (!alive.current) return;
    if (result.ok) {
      onClose();
    } else {
      setSaving(false);
      setFailure(result.message);
    }
  }

  /** The keyboard has no use in a picker, and it would cover half of it. */
  function open(next: 'day' | 'time'): void {
    (document.activeElement as HTMLElement | null)?.blur();
    setPicker(next);
  }

  if (picker === 'day') {
    return (
      <DayPicker
        today={today}
        selected={dateOf(day, today)}
        onPick={(date) => {
          setDay(choiceFor(date, today));
          setPicker(null);
        }}
        onBack={() => setPicker(null)}
      />
    );
  }
  if (picker === 'time') {
    return (
      <TimePicker
        initial={time ?? MORNING}
        onSet={(next) => {
          setTime(next);
          setPicker(null);
        }}
        onBack={() => setPicker(null)}
      />
    );
  }

  const chips = dayChips(today);
  const pickedDate = 'date' in day ? day.date : null;
  const message = missing ?? failure;
  return (
    <Frame label="Add to the family calendar">
      <header class="add-head">
        <h2>Add to the family calendar</h2>
        <div class="add-actions">
          <button type="button" class="add-action" disabled={saving} onClick={() => guarded(onClose)}>Cancel</button>
          <button type="button" class="add-action primary" disabled={saving} onClick={() => guarded(() => void save().catch(console.error))}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </header>

      <input
        ref={field}
        class="add-field"
        type="text"
        aria-label="Title"
        aria-invalid={missing !== null && title.trim() === '' ? 'true' : undefined}
        placeholder="What is it?"
        enterkeyhint="done"
        autocomplete="off"
        autocapitalize="sentences"
        maxLength={120}
        value={title}
        onInput={(event) => setTitle(event.currentTarget.value)}
        onKeyDown={(event) => {
          // "Done" on the keyboard puts it away; the day, time and who are next, and Save is the person's to press.
          if (event.key === 'Enter') {
            event.preventDefault();
            field.current?.blur();
          }
        }}
      />

      <div class="add-label" aria-hidden="true">Day</div>
      <div class="add-opts" role="group" aria-label="Day">
        {chips.map((chip) => (
          <button
            key={chip.offset}
            type="button"
            class="add-opt"
            aria-pressed={pressed('offset' in day && day.offset === chip.offset)}
            onClick={() => setDay({ offset: chip.offset })}
          >
            {chip.label}
          </button>
        ))}
        <button type="button" class="add-opt" aria-pressed={pressed(pickedDate !== null)} onClick={() => guarded(() => open('day'))}>
          {pickedDate === null ? 'Pick a date…' : dateLabel(pickedDate)}
        </button>
      </div>

      <div class="add-label" aria-hidden="true">Time</div>
      <div class="add-opts" role="group" aria-label="Time">
        <button type="button" class="add-opt" aria-pressed={pressed(time === null)} onClick={() => setTime(null)}>All day</button>
        <button type="button" class="add-opt" aria-pressed={pressed(time === MORNING)} onClick={() => setTime(MORNING)}>Morning</button>
        <button
          type="button"
          class="add-opt"
          aria-pressed={pressed(time !== null && time !== MORNING)}
          onClick={() => guarded(() => open('time'))}
        >
          {time === null || time === MORNING ? 'Pick a time…' : timeLabel(time)}
        </button>
      </div>

      <div class="add-label" aria-hidden="true">Who</div>
      <div class="add-opts" role="group" aria-label="Who">
        {state.people.map((person) => (
          <button
            key={person.id}
            type="button"
            class="add-opt"
            aria-pressed={pressed(people.has(person.id))}
            onClick={() =>
              setPeople((current) => {
                const next = new Set(current);
                if (!next.delete(person.id)) next.add(person.id);
                return next;
              })
            }
          >
            <span class="dot" aria-hidden="true" style={{ background: person.color, color: inkFor(person.color) }}>
              {person.initial}
            </span>
            {person.name}
          </button>
        ))}
      </div>

      {message === null ? (
        <p class="add-hint">Saves to the shared Family calendar. Edit or delete it from your phone.</p>
      ) : (
        <p class="add-error" role="alert">{message}</p>
      )}
    </Frame>
  );
}
