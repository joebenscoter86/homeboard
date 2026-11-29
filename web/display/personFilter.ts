import { useState } from 'preact/hooks';
import type { Person } from '@shared/types';

/** The chosen person, kept by the shell so that Home, Week and Month filter to the same one. */
export interface PersonFilter {
  selected: string | null;
  onSelect(id: string | null): void;
}

/**
 * Which person a view's days are filtered to, and how to change it: the shell's choice when it passes
 * one (it keeps it from view to view and clears it after the idle time), else the view's own. A person
 * who is gone from the state (Filming mode, say) filters nothing: it would show an empty screen.
 */
export function usePersonFilter(shared: PersonFilter | undefined, people: Person[]): { person: string | null; select(id: string | null): void } {
  const [own, setOwn] = useState<string | null>(null);
  const chosen = shared ? shared.selected : own;
  return {
    person: people.some((p) => p.id === chosen) ? chosen : null,
    select: shared ? shared.onSelect : setOwn,
  };
}
