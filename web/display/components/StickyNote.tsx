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
  /** Given, the note shows a dismiss button. */
  onDismiss?(id: string): void;
  size?: 'board' | 'home';
}

/** "Sam · 6:48am", with the weekday for one from an earlier day; no author (Filming mode), no byline. */
export function bylineOf(note: Note, tz: string, nowMs: number): string | null {
  if (note.author === '') return null;
  const created = Date.parse(note.createdAt);
  if (!Number.isFinite(created)) return note.author;
  const day = localDate(created, tz) === localDate(nowMs, tz) ? '' : `${weekdayShort(created, tz)} `;
  return `${note.author} · ${day}${timeOfDay(created, tz)}`;
}

/** A fridge note as a sticky note: flat paper, a slight tilt, handwriting. */
export function StickyNote({ note, tz, nowMs, arrived, onDismiss, size = 'home' }: StickyNoteProps) {
  // Once it has arrived the class stays for as long as the note is on screen, so a re-render
  // cannot cut the animation short. It still plays only once.
  const stuck = useRef(false);
  if (arrived) stuck.current = true;

  const { paper, tiltDeg } = stickyLook(note.id);
  const byline = bylineOf(note, tz, nowMs);
  const classes = ['sticky', `sticky-${size}`, `paper-${paper}`, textSizeClass(note.text)];
  if (stuck.current) classes.push('sticky-arrived');
  return (
    <section class={classes.join(' ')} style={`--tilt:${tiltDeg}deg;transform:rotate(${tiltDeg}deg)`}>
      {onDismiss && (
        <button type="button" class="sticky-dismiss" aria-label="Dismiss note" onClick={() => onDismiss(note.id)}>
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" fill="none" />
          </svg>
        </button>
      )}
      <p class="sticky-text">{note.text}</p>
      {byline !== null && <span class="byline">{byline}</span>}
    </section>
  );
}
