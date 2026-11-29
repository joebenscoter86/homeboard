// Calendars: which Google calendars and ICS feeds the fridge reads, whose they are, how much of each it
// shows, and which one it adds events to. The Worker's refusals (400, 409) are shown as they come.
// A feed's address is a secret in all but name, so it appears only in the edit form, never in the list.
import { useState } from 'preact/hooks';
import { api } from '../api';
import { timeAgo } from '../format';
import type { Calendar, CalendarFields, CalendarKind, CalendarRole, DisplayMode, Person } from '../types';
import { ErrorLine, Section, useAction, useLoad } from '../ui';

const KIND_TEXT: Record<CalendarKind, string> = { google: 'Google calendar', ics: 'ICS feed' };
const ROLE_TEXT: Record<CalendarRole, string> = { events: 'Everyday', filming: 'Filming mode only' };
const DISPLAY_TEXT: Record<DisplayMode, string> = { full: 'Full details', busy: 'Busy only', hidden: 'Hidden' };

const NEW_CALENDAR: CalendarFields = {
  kind: 'google', source: '', label: '', personId: null, role: 'events', writable: false, displayMode: 'full',
};

/** The seven fields of `calendar`, and nothing of its id or sync status. */
const fieldsOf = ({ kind, source, label, personId, role, writable, displayMode }: Calendar): CalendarFields => ({
  kind, source, label, personId, role, writable, displayMode,
});

const options = <T extends string>(texts: Record<T, string>) =>
  (Object.keys(texts) as T[]).map((value) => <option key={value} value={value}>{texts[value]}</option>);

function CalendarForm({ calendar, people, onSave, onCancel, onDelete }: {
  calendar?: Calendar;
  people: Person[];
  onSave(fields: CalendarFields): Promise<void>;
  onCancel(): void;
  onDelete?(): Promise<void>;
}) {
  const { busy, error, run } = useAction();
  const [fields, setFields] = useState<CalendarFields>(calendar ? fieldsOf(calendar) : NEW_CALENDAR);
  const set = (change: Partial<CalendarFields>) => setFields((current) => ({ ...current, ...change }));
  const isIcs = fields.kind === 'ics';

  function submit(event: Event) {
    event.preventDefault();
    // An ICS feed cannot be written to; the Worker refuses it, so the form never asks.
    // A person removed since this page loaded the calendar is already gone from it on the server: send none, not their id.
    const personId = people.some((p) => p.id === fields.personId) ? fields.personId : null;
    void run(() => onSave({ ...fields, personId, source: fields.source.trim(), label: fields.label.trim(), writable: fields.writable && !isIcs }));
  }

  function remove() {
    if (confirm(`Remove ${calendar?.label}? Its events leave the fridge.`)) void run(onDelete!);
  }

  return (
    <form class="form card" onSubmit={submit}>
      <label class="field">
        Type
        <select value={fields.kind} onChange={(e) => set({ kind: e.currentTarget.value as CalendarKind, writable: false })}>
          {options(KIND_TEXT)}
        </select>
      </label>
      <label class="field">
        {isIcs ? 'Feed URL' : 'Calendar ID'}
        <input
          type="text"
          value={fields.source}
          required
          autoCapitalize="off"
          autoCorrect="off"
          spellcheck={false}
          placeholder={isIcs ? 'https://example.com/feed.ics' : 'family@group.calendar.google.com'}
          onInput={(e) => set({ source: e.currentTarget.value })}
        />
      </label>
      {!isIcs && <p class="hint">Share the calendar with Homeboard's service account first.</p>}
      <label class="field">
        Name
        <input type="text" value={fields.label} maxLength={40} required autoComplete="off" onInput={(e) => set({ label: e.currentTarget.value })} />
      </label>
      <label class="field">
        Person
        <select value={fields.personId ?? ''} onChange={(e) => set({ personId: e.currentTarget.value || null })}>
          <option value="">No one</option>
          {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
      <label class="field">
        Used for
        <select value={fields.role} onChange={(e) => set({ role: e.currentTarget.value as CalendarRole })}>{options(ROLE_TEXT)}</select>
      </label>
      <label class="field">
        On the fridge
        <select value={fields.displayMode} onChange={(e) => set({ displayMode: e.currentTarget.value as DisplayMode })}>
          {options(DISPLAY_TEXT)}
        </select>
      </label>
      <label class="check">
        <input type="checkbox" checked={fields.writable && !isIcs} disabled={isIcs} onChange={(e) => set({ writable: e.currentTarget.checked })} />
        The fridge can add events here
      </label>
      <p class="hint">Only one calendar of each kind of use can take new events, and only a Google calendar.</p>
      <ErrorLine message={error} />
      <div class="actions">
        <button type="submit" class="btn primary" disabled={busy}>Save</button>
        <button type="button" class="btn" disabled={busy} onClick={onCancel}>Cancel</button>
        {onDelete && <button type="button" class="btn danger" disabled={busy} onClick={remove}>Delete</button>}
      </div>
    </form>
  );
}

function syncText(calendar: Calendar, now: number): string {
  if (calendar.failingSince) {
    return `Not syncing since ${timeAgo(calendar.failingSince, now)}${calendar.lastError ? ` (${calendar.lastError})` : ''}`;
  }
  return calendar.lastOkAt ? `Synced ${timeAgo(calendar.lastOkAt, now)}` : 'Not synced yet';
}

/** `people` is undefined until they are loaded: the list waits for them, as editing a calendar without them would drop its person. */
export function Calendars({ people }: { people: Person[] | undefined }) {
  const { data: calendars, error, reload } = useLoad(async () => (await api.get<{ calendars: Calendar[] }>('/api/app/calendars')).calendars);
  /** The id of the calendar being edited, 'new' for the add form, or null. */
  const [editing, setEditing] = useState<string | null>(null);
  const now = Date.now();
  const ready = calendars !== undefined && people !== undefined;

  const close = () => setEditing(null);
  const saved = async () => {
    close();
    await reload();
  };

  return (
    <Section title="Calendars" hint="The sync reads these every two minutes.">
      <ErrorLine message={error} />
      {ready && calendars.length === 0 && editing !== 'new' && <p class="empty">No calendars yet.</p>}
      <ul class="cards">
        {ready && calendars.map((calendar) => {
          if (editing === calendar.id) {
            return (
              <li key={calendar.id}>
                <CalendarForm
                  calendar={calendar}
                  people={people}
                  onCancel={close}
                  onSave={async (fields) => {
                    await api.put(`/api/app/calendars/${calendar.id}`, fields);
                    await saved();
                  }}
                  onDelete={async () => {
                    await api.del(`/api/app/calendars/${calendar.id}`);
                    await saved();
                  }}
                />
              </li>
            );
          }
          const owner = people.find((p) => p.id === calendar.personId);
          const meta = [
            KIND_TEXT[calendar.kind],
            owner?.name,
            DISPLAY_TEXT[calendar.displayMode],
            calendar.role === 'filming' ? 'Filming mode only' : undefined,
            calendar.writable ? 'Fridge adds events here' : undefined,
          ].filter(Boolean).join(' · ');
          return (
            <li key={calendar.id} class="card">
              <div class="row">
                <h3 class="grow">{calendar.label}</h3>
                <button type="button" class="btn small" aria-label={`Edit ${calendar.label}`} onClick={() => setEditing(calendar.id)}>Edit</button>
              </div>
              <p class="meta">{meta}</p>
              <p class={`meta${calendar.failingSince ? ' bad' : ''}`}>{syncText(calendar, now)}</p>
            </li>
          );
        })}
      </ul>
      {ready && (editing === 'new' ? (
        <CalendarForm
          people={people}
          onCancel={close}
          onSave={async (fields) => {
            await api.post('/api/app/calendars', fields);
            await saved();
          }}
        />
      ) : (
        <button type="button" class="btn" onClick={() => setEditing('new')}>Add calendar</button>
      ))}
    </Section>
  );
}
