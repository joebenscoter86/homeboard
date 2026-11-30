import { useRef } from 'preact/hooks';
import type { Note } from '@shared/types';

const NONE: ReadonlySet<string> = new Set();

/**
 * The ids of notes that appeared after the first render, for the one render pass in which they
 * appear. The first render reports none, so a page load or reload never animates what was already
 * on the fridge. The ids seen are kept in memory only.
 */
export function useArrivals(notes: Note[]): ReadonlySet<string> {
  const seen = useRef<Set<string> | null>(null);
  if (seen.current === null) {
    seen.current = new Set(notes.map((n) => n.id));
    return NONE;
  }
  let arrivals: Set<string> | null = null;
  for (const { id } of notes) {
    if (!seen.current.has(id)) {
      seen.current.add(id);
      (arrivals ??= new Set()).add(id);
    }
  }
  return arrivals ?? NONE;
}
