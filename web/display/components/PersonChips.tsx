import type { Person } from '@shared/types';
import { inkFor } from '../logic/format';

export interface PersonChipsProps {
  people: Person[];
  /** The person the days are filtered to, or null for everyone. */
  selected: string | null;
  /** The person tapped, or null for a second tap on the selected one (which clears the filter). */
  onSelect(id: string | null): void;
}

/** One chip per person, in their color. A tap filters the days to that person; a second tap clears it. */
export function PersonChips({ people, selected, onSelect }: PersonChipsProps) {
  return (
    <nav class={selected === null ? 'chips' : 'chips filtering'} aria-label="People">
      {people.map((person) => (
        <button
          key={person.id}
          type="button"
          class="chip"
          aria-pressed={selected === person.id ? 'true' : 'false'}
          onClick={() => onSelect(selected === person.id ? null : person.id)}
        >
          <span class="dot" aria-hidden="true" style={{ background: person.color, color: inkFor(person.color) }}>
            {person.initial}
          </span>
          {person.name}
        </button>
      ))}
    </nav>
  );
}
