// What the screens say of an event itself, apart from when it is: who it is for and what it is called.
// Here and not in a component, so the grids in layout.ts can name events the way the views do.
import type { AgendaEvent, Person } from '@shared/types';

/** What to show of an event the server masked, or one with no title: it is busy, and where is none of our business. */
export const isHidden = (event: AgendaEvent): boolean => event.busy || event.title === null;

/** The people an event is for, as far as the screen knows them (Filming mode drops the rest). */
export const ownersOf = (event: AgendaEvent, people: Map<string, Person>): Person[] =>
  event.people.flatMap((id) => people.get(id) ?? []);

/** What an event is called: its title, or "Busy" when it is hidden. */
export const titleOf = (event: AgendaEvent): string => (isHidden(event) ? 'Busy' : event.title!);
