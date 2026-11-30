// The screen the fridge is showing: Home or one of its views, the board, the dim night clock, or
// nothing, chosen by the mode machine (screenMachine.ts) from touches, sightings and the time. This
// draws it, feeds it the touches and sightings, runs its timer, and lays the pixel shift over all of it.
import type { ComponentType } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { onPresence } from './bridge';
import { useDisplay } from './context';
import { guarded } from './guarded';
import { createNotesWatch } from './notesWatch';
import { createScreenMachine, type ScreenMachine } from './screenMachine';
import type { ViewProps } from './viewProps';
import { AddSheet } from './views/AddSheet';
import { Board } from './views/Board';
import { Home, type HomeProps } from './views/Home';
import { Month } from './views/Month';
import { NightClock } from './views/NightClock';
import { Week } from './views/Week';

const NOTES_REV_URL = '/api/display/notes-rev';

/** How often the mode is looked at again, apart from at each touch and sighting. */
const TICK_MS = 2_000;
/**
 * After a touch that only woke the screen, the click it leads to is dropped if it comes within this
 * time. The touch is over by then, and the page under the finger is Home, whose buttons it must not press.
 */
const WAKE_CLICK_MS = 1_500;
/** What keyboard use looks like to the page: a soft keyboard does not always send `keydown`, but it always sends `input`. */
const KEYBOARD_EVENTS = ['keydown', 'input', 'focusin'] as const;

export function Screen({ Home: HomeView = Home }: { Home?: ComponentType<HomeProps> } = {}) {
  const display = useDisplay();
  // What the machine reads, so it always sees the latest state however long it has been alive.
  const latest = useRef(display);
  latest.current = display;
  const [machine] = useState<ScreenMachine>(() =>
    createScreenMachine({
      clock: display.clock,
      config: () => latest.current.state.config,
    }),
  );
  const [snapshot, setSnapshot] = useState(() => machine.snapshot());
  const root = useRef<HTMLDivElement>(null);
  const { state } = display;

  useEffect(() => {
    const unsubscribe = machine.subscribe(setSnapshot);
    setSnapshot(machine.snapshot());
    return unsubscribe;
  }, [machine]);

  // A new state can change the settings, which the mode depends on.
  useEffect(() => guarded(() => machine.evaluate()), [machine, state.config]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      guarded(() => machine.evaluate());
      timer = setTimeout(tick, TICK_MS);
    };
    timer = setTimeout(tick, TICK_MS);
    const evaluateIfVisible = () => {
      if (!document.hidden) guarded(() => machine.evaluate()); // the screen has just come back from a sleep
    };
    document.addEventListener('visibilitychange', evaluateIfVisible);
    const stopPresence = onPresence(() => guarded(() => machine.presence()));
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', evaluateIfVisible);
      stopPresence();
    };
  }, [machine]);

  // Every touch is noted before anything under it sees it. One that wakes the screen does no more
  // than that: the click that follows it is stopped before it reaches the page.
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    let dropClicksUntil = 0;
    const onPointerDown = () =>
      guarded(() => {
        dropClicksUntil = machine.touch() ? performance.now() + WAKE_CLICK_MS : 0;
      });
    // Typing is a touch too: a title typed on the keyboard is no touch of the glass, and without this
    // the Add sheet would be lost to the return to Home, or to the photos, in the middle of a word.
    const onKeyboard = () => guarded(() => void machine.touch());
    const onClick = (event: Event) => {
      const drop = performance.now() < dropClicksUntil;
      dropClicksUntil = 0;
      if (!drop) return;
      event.stopPropagation();
      event.preventDefault();
    };
    el.addEventListener('pointerdown', onPointerDown, { capture: true, passive: true });
    el.addEventListener('click', onClick, { capture: true });
    for (const type of KEYBOARD_EVENTS) el.addEventListener(type, onKeyboard, { capture: true, passive: true });
    return () => {
      el.removeEventListener('pointerdown', onPointerDown, { capture: true });
      el.removeEventListener('click', onClick, { capture: true });
      for (const type of KEYBOARD_EVENTS) el.removeEventListener(type, onKeyboard, { capture: true });
    };
  }, [machine]);

  const { mode, view, epoch, shift } = snapshot;

  // The quick check for new notes: a note texted to the fridge shows within seconds, not at the next 30 s poll.
  // Only while the page is visible and the screen is not dark; the poller stays the one that fetches and unpairs.
  const modeNow = useRef(mode);
  modeNow.current = mode;
  const { poller } = display;
  useEffect(() => {
    const watch = createNotesWatch({
      url: NOTES_REV_URL,
      isActive: () => document.visibilityState === 'visible' && modeNow.current !== 'night-dark',
      onChange: () => poller.pokeNow(),
    });
    watch.start();
    return () => watch.stop();
  }, [poller]);
  // The person the days are filtered to, for Home, Week and Month alike: the Week button on a filtered
  // Home shows that person's week. A new epoch (Home after the idle time) starts again with nobody.
  const [chosen, setChosen] = useState<{ epoch: number; id: string | null }>({ epoch, id: null });
  const props: ViewProps = {
    onAdd: () => guarded(() => machine.setView('add')),
    onDays: () => guarded(() => machine.setView('home')),
    onWeek: () => guarded(() => machine.setView('week')),
    onMonth: () => guarded(() => machine.setView('month')),
    onPhotos: () => guarded(() => machine.showPhotos()),
    personFilter: {
      selected: chosen.epoch === epoch ? chosen.id : null,
      onSelect: (id) => setChosen({ epoch, id }),
    },
  };
  // Add is Home with the sheet over it.
  const Interactive = view === 'week' ? Week : view === 'month' ? Month : HomeView;

  // The shift moves what is drawn and not the black behind it, so no edge of the page shows at night.
  return (
    <div class={`screen ${mode}`} ref={root}>
      {mode !== 'night-dark' && (
        <div class="shifter" data-view={view} style={{ transform: `translate(${shift.x}px, ${shift.y}px)` }}>
          {mode === 'interactive' && <Interactive key={epoch} {...props} />}
          {mode === 'interactive' && view === 'add' && <AddSheet onClose={() => guarded(() => machine.setView('home'))} />}
          {mode === 'photos' && <Board />}
          {mode === 'night-wake' && <NightClock />}
        </div>
      )}
    </div>
  );
}
