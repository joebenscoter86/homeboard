import { useRef } from 'preact/hooks';
import type { Note } from '@shared/types';
import { localDate } from '@time/tz';
import { timeOfDay, weekdayShort } from '../logic/format';
import { stickyLook, textSizeClass } from '../logic/sticky';

export interface StickyNoteProps {
  note: Note;
  tz: string;
  /** Server time. */
  nowMs: number;
  /** The note appeared while the page was running: play the stick animation. */
  arrived: boolean;
  /** Given, the note shows a check box. `done` is the state the tap asks for. */
  onToggleDone?(id: string, done: boolean): void;
  size?: 'board' | 'home';
}

/** The time in a byline: the time of day, with the weekday for one from an earlier day. */
function stamp(ms: number, tz: string, nowMs: number): string {
  const day = localDate(ms, tz) === localDate(nowMs, tz) ? '' : `${weekdayShort(ms, tz)} `;
  return `${day}${timeOfDay(ms, tz)}`;
}

/**
 * "Sam · 6:48am" for a new note, with the weekday for one from an earlier day; no author (Filming
 * mode), no byline. A done note reads "✓ Done by alex · 7:10pm", or "✓ Done · 7:10pm" when the
 * name isn't known.
 */
export function bylineOf(note: Note, tz: string, nowMs: number): string | null {
  if (note.doneAt !== null) {
    const done = Date.parse(note.doneAt);
    const who = note.doneBy === null ? 'Done' : `Done by ${note.doneBy}`;
    return Number.isFinite(done) ? `✓ ${who} · ${stamp(done, tz, nowMs)}` : `✓ ${who}`;
  }
  if (note.author === '') return null;
  const created = Date.parse(note.createdAt);
  if (!Number.isFinite(created)) return note.author;
  return `${note.author} · ${stamp(created, tz, nowMs)}`;
}

/** A fridge note as a sticky note: flat paper, a slight tilt, handwriting. */
export function StickyNote({ note, tz, nowMs, arrived, onToggleDone, size = 'home' }: StickyNoteProps) {
  // Once it has arrived the class stays for as long as the note is on screen, so a re-render
  // cannot cut the animation short. It still plays only once.
  const stuck = useRef(false);
  if (arrived) stuck.current = true;

  const { paper, tiltDeg } = stickyLook(note.id);
  const done = note.doneAt !== null;
  const byline = bylineOf(note, tz, nowMs);
  const classes = ['sticky', `sticky-${size}`, `paper-${paper}`, textSizeClass(note.text)];
  if (done) classes.push('sticky-done');
  if (stuck.current) classes.push('sticky-arrived');
  return (
    <section class={classes.join(' ')} style={`--tilt:${tiltDeg}deg;transform:rotate(${tiltDeg}deg)`}>
      {onToggleDone && (
        <button
          type="button"
          class="sticky-check"
          aria-label={done ? 'Mark not done' : 'Mark done'}
          aria-pressed={done}
          onClick={() => onToggleDone(note.id, !done)}
        >
          <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true">
            <rect x="3.5" y="3.5" width="17" height="17" rx="4" stroke="currentColor" stroke-width="2.2" fill="none" />
            {done && <path d="M8 12.5l3 3 5-6" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" fill="none" />}
          </svg>
        </button>
      )}
      <p class="sticky-text">{note.text}</p>
      {byline !== null && <span class="byline">{byline}</span>}
    </section>
  );
}
