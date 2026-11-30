// The board, the fridge's idle screen (the `photos` mode): the family's photos crossfade on the left
// with up to three sticky notes on them, and the day is in a column on the right, so a glance from
// across the kitchen shows today, tomorrow and the house reminders. With no photos the left is a
// plain cork board for the notes. Nobody is touching it (a touch opens Home), so nothing here is
// tappable, and it stays simple: two stacked images and a fade of opacity, which is all the
// animation the display allows itself (PRD 7.4) besides a note's one-time stick.
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Note, PhotoRef } from '@shared/types';
import { AgendaColumn } from '../components/AgendaColumn';
import { StickyNote } from '../components/StickyNote';
import { useDisplay } from '../context';
import { advance, failed, loaded, start, sync } from '../logic/slideshow';
import { useArrivals } from '../useArrivals';
import { useServerNow } from '../useServerNow';

/** How long each photo stays. */
const SLIDE_MS = 30_000;
const MAX_STICKIES = 3;
/** The photo area's shape: `--board-photo-w` by the screen's 800 px, in styles.css. */
const AREA_ASPECT = 860 / 800;
/**
 * How far a photo's shape may be from the area's, either way, and still fill it: at 1.35 at most about
 * a quarter of it is cut off. Wider or taller, it is shown whole on the mat, so no face is cut.
 */
const COVER_WITHIN = 1.35;

function fitOf(photo: PhotoRef): 'cover' | 'contain' {
  if (!(photo.width > 0 && photo.height > 0)) return 'contain'; // a size it does not know: crop nothing
  const ratio = photo.width / photo.height / AREA_ASPECT;
  return Math.max(ratio, 1 / ratio) <= COVER_WITHIN ? 'cover' : 'contain';
}

/** Newest first: the newest is the one most likely to have just been texted. */
const newestFirst = (notes: Note[]): Note[] =>
  [...notes].sort((x, y) => (Date.parse(y.createdAt) || 0) - (Date.parse(x.createdAt) || 0));

export function Board() {
  const { state, clock } = useDisplay();
  const nowMs = useServerNow(clock);
  const { photos, people, events, weather, notes, config } = state;
  const tz = config.timezone;
  // On every note the state has, so one that comes into view when another goes is not taken for new.
  const arrivals = useArrivals(notes);

  // What the timer and the image events read, since they outlive the render that set them up.
  const latest = useRef(photos);
  latest.current = photos;
  const [show, setShow] = useState(() => start(photos));

  // A new playlist (a poll, the midnight reshuffle): the slideshow carries on from the photo it is on.
  useEffect(() => setShow((current) => sync(current, photos)), [photos]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      setShow((current) => advance(current, latest.current));
      timer = setTimeout(tick, SLIDE_MS);
    };
    timer = setTimeout(tick, SLIDE_MS);
    return () => clearTimeout(timer);
  }, []);

  /**
   * The photo as the latest state has it (its caption may have been edited), or null if the state no
   * longer lists it: hidden on the phone, or Filming mode has swapped the playlist. Such a photo is
   * not drawn, nor is its caption, though the slideshow has not heard yet (an effect runs after the
   * browser has painted, and one frame of someone else's photo and sender is one too many).
   */
  const current = (photo: PhotoRef | null): PhotoRef | null =>
    photo === null ? null : (photos.find((p) => p.id === photo.id) ?? null);
  const caption = current(show.slots[show.front])?.caption ?? null;
  const shown = newestFirst(notes);

  return (
    <main class="board">
      <section class={photos.length === 0 ? 'board-photos board-empty' : 'board-photos'}>
        {photos.length > 0 && (
          <div class="slides">
            {([0, 1] as const).map((slot) => {
              const photo = current(show.slots[slot]);
              if (!photo) return null;
              const classes = ['slide', fitOf(photo), show.front === slot && 'shown'].filter(Boolean).join(' ');
              return (
                <img
                  key={slot}
                  class={classes}
                  src={photo.url}
                  alt=""
                  decoding="async"
                  onLoad={() => setShow((s) => loaded(s, slot))}
                  onError={() => setShow((s) => failed(s, slot, latest.current))}
                />
              );
            })}
          </div>
        )}

        {caption && <div class="board-caption">{caption}</div>}

        {shown.length > 0 && (
          <div class="board-notes">
            {shown.slice(0, MAX_STICKIES).map((note) => (
              <StickyNote key={note.id} note={note} tz={tz} nowMs={nowMs} arrived={arrivals.has(note.id)} size="board" />
            ))}
            {shown.length > MAX_STICKIES && <p class="board-more">{`+${shown.length - MAX_STICKIES} more`}</p>}
          </div>
        )}
      </section>

      <AgendaColumn events={events} people={people} weather={weather} nowMs={nowMs} tz={tz} />
    </main>
  );
}
