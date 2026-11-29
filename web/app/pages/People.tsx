// People: the names, initials and colors that mark whose event is whose on the fridge.
import { useEffect, useState } from 'preact/hooks';
import { api } from '../api';
import type { Person } from '../types';
import { ErrorLine, Section, useAction, useLoad } from '../ui';

interface PersonFields {
  name: string;
  initial: string;
  color: string;
}

/** Colors a new person is offered, the first one nobody has. `#rrggbb` only: the Worker takes nothing else. */
const PALETTE = ['#4fb3a9', '#f08a6c', '#e8b85c', '#7aa2f7', '#b48ead', '#8fbf6a', '#d98cb3', '#5cb8d6'];

const firstLetter = (name: string): string => [...name.trim()][0]?.toUpperCase() ?? '';

function PersonForm({ person, defaultColor, onSave, onCancel, onDelete }: {
  person?: Person;
  defaultColor: string;
  onSave(fields: PersonFields): Promise<void>;
  onCancel(): void;
  onDelete?(): Promise<void>;
}) {
  const { busy, error, run } = useAction();
  const [name, setName] = useState(person?.name ?? '');
  const [initial, setInitial] = useState(person?.initial ?? '');
  const [initialEdited, setInitialEdited] = useState(person !== undefined);
  const [color, setColor] = useState(person?.color ?? defaultColor);

  function submit(event: Event) {
    event.preventDefault();
    void run(() => onSave({ name: name.trim(), initial: initial.trim(), color }));
  }

  function remove() {
    if (confirm(`Remove ${person?.name}? Their calendars stay, but no longer belong to anyone.`)) void run(onDelete!);
  }

  return (
    <form class="form card" onSubmit={submit}>
      <label class="field">
        Name
        <input
          type="text"
          value={name}
          maxLength={40}
          required
          autoComplete="off"
          onInput={(e) => {
            setName(e.currentTarget.value);
            if (!initialEdited) setInitial(firstLetter(e.currentTarget.value)); // follows the name until it is edited
          }}
        />
      </label>
      <div class="pair">
        <label class="field">
          Initial
          <input
            type="text"
            value={initial}
            maxLength={2}
            required
            autoComplete="off"
            onInput={(e) => {
              setInitial(e.currentTarget.value);
              setInitialEdited(true);
            }}
          />
        </label>
        <label class="field">
          Color
          <input type="color" value={color} onInput={(e) => setColor(e.currentTarget.value)} />
        </label>
      </div>
      <ErrorLine message={error} />
      <div class="actions">
        <button type="submit" class="btn primary" disabled={busy}>Save</button>
        <button type="button" class="btn" disabled={busy} onClick={onCancel}>Cancel</button>
        {onDelete && <button type="button" class="btn danger" disabled={busy} onClick={remove}>Delete</button>}
      </div>
    </form>
  );
}

/** `onLoaded` is told the people each time they are loaded or changed, so the calendars below can offer them. */
export function People({ onLoaded }: { onLoaded?(people: Person[]): void }) {
  const { data: people, error, reload } = useLoad(async () => (await api.get<{ people: Person[] }>('/api/app/people')).people);
  /** The id of the person being edited, 'new' for the add form, or null. */
  const [editing, setEditing] = useState<string | null>(null);

  useEffect(() => {
    if (people) onLoaded?.(people);
  }, [people]);

  const close = () => setEditing(null);
  const saved = async () => {
    close();
    await reload();
  };
  const defaultColor = PALETTE.find((c) => !people?.some((p) => p.color.toLowerCase() === c)) ?? PALETTE[0]!;

  return (
    <Section title="People" hint="The colored chips on the fridge. A calendar can belong to one person.">
      <ErrorLine message={error} />
      {people?.length === 0 && editing !== 'new' && <p class="empty">Nobody yet.</p>}
      <ul class="cards">
        {people?.map((person) =>
          editing === person.id ? (
            <li key={person.id}>
              <PersonForm
                person={person}
                defaultColor={defaultColor}
                onCancel={close}
                onSave={async (fields) => {
                  await api.put(`/api/app/people/${person.id}`, fields);
                  await saved();
                }}
                onDelete={async () => {
                  await api.del(`/api/app/people/${person.id}`);
                  await saved();
                }}
              />
            </li>
          ) : (
            <li key={person.id} class="card row">
              <span class="chip" style={{ background: person.color }} aria-hidden="true">{person.initial}</span>
              <span class="grow">{person.name}</span>
              <button type="button" class="btn small" aria-label={`Edit ${person.name}`} onClick={() => setEditing(person.id)}>Edit</button>
            </li>
          ),
        )}
      </ul>
      {editing === 'new' ? (
        <PersonForm
          defaultColor={defaultColor}
          onCancel={close}
          onSave={async (fields) => {
            await api.post('/api/app/people', fields);
            await saved();
          }}
        />
      ) : (
        <button type="button" class="btn" onClick={() => setEditing('new')}>Add person</button>
      )}
    </Section>
  );
}
