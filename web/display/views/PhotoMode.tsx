// Photo mode (docs/mockups/photo.png): the family's photos fill the screen and crossfade, with the
// time, the weather and the next two events along the bottom so the fridge still does its job.
// Nobody is looking at it, so it stays simple: two stacked images and a fade of opacity, which is
// all the animation the display allows itself (PRD 7.4).
import { useEffect, useRef, useState } from 'preact/hooks';
import type { PhotoRef } from '@shared/types';
import { FilmingDot } from '../components/FilmingDot';
import { freshWeather } from '../components/Weather';
import { useDisplay } from '../context';
import { ownersOf, titleOf } from '../logic/events';
import { clockFace, timeOfDay } from '../logic/format';
import { advance, failed, loaded, start, sync } from '../logic/slideshow';
import { nextEvents } from '../logic/upcoming';
import { useServerNow } from '../useServerNow';

/** How long each photo stays. */
const SLIDE_MS = 30_000;
const STRIP_EVENTS = 2;

/** `cover` fills the screen and crops, which suits a landscape photo; a portrait one is shown whole on black. */
const fitOf = (photo: PhotoRef): 'cover' | 'contain' => (photo.width > photo.height ? 'cover' : 'contain');

export function PhotoMode() {
  const { state, clock } = useDisplay();
  const nowMs = useServerNow(clock);
  const { photos, people, events, weather, config } = state;
  const tz = config.timezone;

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

  const forecast = freshWeather(weather, nowMs);
  const byId = new Map(people.map((person) => [person.id, person]));
  const upcoming = nextEvents(events, nowMs, tz, STRIP_EVENTS);

  return (
    <main class="photo-mode">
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

      {caption && <div class="photo-credit">{caption}</div>}

      <div class="photo-strip">
        <div class="photo-time">
          {clockFace(nowMs, tz).time}
          <FilmingDot />
        </div>
        {forecast && <div class="photo-weather">{`${forecast.tempF}° · ${forecast.precipNote ?? forecast.label}`}</div>}
        <div class="photo-next">
          {upcoming.map(({ event, day }) => {
            const color = ownersOf(event, byId)[0]?.color;
            const when = timeOfDay(Date.parse(event.start), tz);
            return (
              <div key={event.id}>
                <i style={color ? { background: color } : undefined} />
                <em>{day === 'Today' ? when : `${day} ${when}`}</em> <b>{titleOf(event)}</b>
              </div>
            );
          })}
        </div>
      </div>
    </main>
  );
}
