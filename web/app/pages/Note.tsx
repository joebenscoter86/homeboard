// Note: post a short note to the fridge and clear the ones still showing.
import { useState } from 'preact/hooks';
import { ApiError, api } from '../api';
import { formatTimeLeft, timeAgo } from '../format';
import type { FridgeNote } from '../types';
import { ErrorLine, Section, useAction, useLoad, useNow, useRefetchOnVisible } from '../ui';

const MAX_LENGTH = 140; // as src/routes/notes.ts
const DONE_VISIBLE_MS = 24 * 3_600_000; // as src/notes/visibility.ts

/** What the lifetime select offers: hours, as `expiresInH` takes them (1 to 168). */
const LIFETIMES: [hours: number, label: string][] = [
  [1, '1 hour'], [4, '4 hours'], [24, '1 day'], [72, '3 days'], [168, '1 week'],
];
const DEFAULT_LIFETIME_H = 24;

export function Note() {
  const { data: notes, error: loadError, reload, setData } = useLoad(async () => (await api.get<{ notes: FridgeNote[] }>('/api/app/notes')).notes);
  const { busy, error, run } = useAction();
  const [text, setText] = useState('');
  const [hours, setHours] = useState(DEFAULT_LIFETIME_H);
  const now = useNow();
  useRefetchOnVisible(reload);

  const length = [...text.trim()].length; // characters, an emoji counting as one, as the Worker counts
  const tooLong = length > MAX_LENGTH;

  async function post(event: Event) {
    event.preventDefault();
    const posted = await run(async () => (await api.post<{ note: FridgeNote }>('/api/app/notes', { text, expiresInH: hours })).note);
    if (posted) {
      setText('');
      setData((list) => [posted, ...(list ?? [])]);
    }
  }

  const clear = (id: string) =>
    run(async () => {
      await api.del(`/api/app/notes/${id}`);
      setData((list) => list?.filter((note) => note.id !== id));
    });

  /** Marks a note done or open again. A 404 means it is already gone, which the fresh list shows, so it is no error. */
  const toggle = (id: string, to: 'done' | 'undone') =>
    run(async () => {
      try {
        await api.post(`/api/app/notes/${id}/${to}`);
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 404)) throw err;
      }
      await reload();
    });

  return (
    <>
      <Section title="New note" hint="It shows on the fridge until it runs out. Mark it done and it stays up, checked off, for a day.">
        <form class="form" onSubmit={post}>
          <label class="field">
            Note
            <textarea rows={3} value={text} onInput={(e) => setText(e.currentTarget.value)} placeholder="Dinner's in the oven" />
          </label>
          <p class={`counter${tooLong ? ' over' : ''}`}>{length}/{MAX_LENGTH}</p>
          <label class="field">
            Stays for
            <select value={hours} onChange={(e) => setHours(Number(e.currentTarget.value))}>
              {LIFETIMES.map(([h, label]) => <option key={h} value={h}>{label}</option>)}
            </select>
          </label>
          <button type="submit" class="btn primary" disabled={busy || length === 0 || tooLong}>Post note</button>
          <ErrorLine message={error} />
        </form>
      </Section>
      <Section title="On the fridge now">
        <ErrorLine message={loadError} />
        {notes?.length === 0 && <p class="empty">Nothing on the fridge right now.</p>}
        <ul class="cards">
          {notes?.map((note) => {
            const done = note.doneAt !== null;
            const left = formatTimeLeft(done ? new Date(Date.parse(note.doneAt!) + DONE_VISIBLE_MS).toISOString() : note.expiresAt, now);
            return (
              <li key={note.id} class={`card note${done ? ' done' : ''}`}>
                <p class="note-text">{note.text}</p>
                <p class="meta">
                  <span>{note.author}</span>
                  {done ? (
                    <>
                      <span>{`Done${note.doneBy ? ` by ${note.doneBy}` : ''} · ${timeAgo(note.doneAt, now)}`}</span>
                      <span>{left ? `leaves the fridge in ${left}` : 'leaving the fridge'}</span>
                    </>
                  ) : (
                    <span>{note.expiresAt === null ? 'no end time' : left ? `${left} left` : 'just ended'}</span>
                  )}
                </p>
                <button type="button" class="btn small" disabled={busy} onClick={() => toggle(note.id, done ? 'undone' : 'done')}>
                  {done ? 'Undo' : 'Done'}
                </button>{' '}
                <button type="button" class="btn small" disabled={busy} onClick={() => clear(note.id)}>Clear</button>
              </li>
            );
          })}
        </ul>
      </Section>
    </>
  );
}
