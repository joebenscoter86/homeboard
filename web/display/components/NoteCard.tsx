import type { Note } from '@shared/types';
import { localDate } from '@time/tz';
import { timeOfDay, weekdayShort } from '../logic/format';

export interface NoteCardProps {
  note: Note;
  tz: string;
  /** Server time. */
  nowMs: number;
  onDismiss(id: string): void;
}

/** "Sam · 6:48am", with the weekday for one from an earlier day; no author (Filming mode), no byline. */
function bylineOf(note: Note, tz: string, nowMs: number): string | null {
  if (note.author === '') return null;
  const created = Date.parse(note.createdAt);
  if (!Number.isFinite(created)) return note.author;
  const day = localDate(created, tz) === localDate(nowMs, tz) ? '' : `${weekdayShort(created, tz)} `;
  return `${note.author} · ${day}${timeOfDay(created, tz)}`;
}

/** A fridge note, with a button big enough for a thumb to dismiss it. */
export function NoteCard({ note, tz, nowMs, onDismiss }: NoteCardProps) {
  const byline = bylineOf(note, tz, nowMs);
  return (
    <section class="card note">
      <button type="button" class="note-dismiss" aria-label="Dismiss note" onClick={() => onDismiss(note.id)}>
        <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
          <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" fill="none" />
        </svg>
      </button>
      <h4>Fridge note</h4>
      <p>{note.text}</p>
      {byline !== null && <span class="byline">{byline}</span>}
    </section>
  );
}
