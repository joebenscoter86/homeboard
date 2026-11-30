// Settings: the Filming switch, "Sync now", and the settings someone may need to change: where the frame
// is (for the weather), its time zone, the address photos are emailed to, who may email them, and whose
// names show in Filming mode. Each setting is saved on its own, as a whole value for its key (see
// src/routes/appSettings.ts), except the email-in address, which the Worker generates.
import { isGeneratedPhotoAddress } from '@shared/photoAddress';
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { api } from '../api';
import { formatTimeLeft } from '../format';
import type { Settings as SettingsData } from '../types';
import { ErrorLine, Section, useAction, useLoad, useNow } from '../ui';

/** Saves one setting; the Worker answers with the value as it stored it (senders come back tidied). */
async function saveSetting<T>(key: keyof SettingsData, value: T): Promise<T> {
  return (await api.put<{ value: T }>(`/api/app/settings/${key}`, { value })).value;
}

/** A setting's form: runs `onSave` on submit, and says "saved" until the next edit. A thrown message is shown. */
function SettingForm({ title, hint, button, savedText, onSave, children }: {
  title: string;
  hint?: string;
  button: string;
  savedText: string;
  onSave(): Promise<void>;
  children: ComponentChildren;
}) {
  const { busy, error, run } = useAction();
  const [saved, setSaved] = useState(false);

  async function submit(event: Event) {
    event.preventDefault();
    setSaved(false);
    const ok = await run(async () => {
      await onSave();
      return true;
    });
    if (ok) setSaved(true);
  }

  return (
    <Section title={title} hint={hint}>
      <form class="form" onSubmit={submit} onInput={() => setSaved(false)}>
        {children}
        <button type="submit" class="btn primary" disabled={busy}>{button}</button>
        <ErrorLine message={error} />
        {saved && <p role="status">{savedText}</p>}
      </form>
    </Section>
  );
}

/**
 * Turns the Worker's refusal of the senders list ("smsSenders[1].phone must be ...") into a plain
 * sentence naming the row the person sees. `rowOf` maps the Worker's index, which counts only the
 * rows that were sent, back to the row's place on the page; labels start at 1.
 */
function senderMessage(err: unknown, rowOf: number[]): Error {
  const message = err instanceof Error ? err.message : String(err);
  const at = /^smsSenders\[(\d+)\]\.(phone|name) (.*)$/.exec(message);
  if (at) return new Error(`${at[2] === 'phone' ? 'Phone' : 'Name'} ${(rowOf[Number(at[1])] ?? Number(at[1])) + 1} ${at[3]}`);
  if (message.startsWith('smsSenders')) return new Error(message.replace(/^smsSenders:?\s*/, 'The list '));
  return err instanceof Error ? err : new Error(message);
}

/** A coordinate typed on a phone: blank is none, and a decimal comma counts. Throws a message for anything else. */
function coordinate(text: string, name: string, limit: number): number | null {
  const trimmed = text.trim().replace(',', '.');
  if (trimmed === '') return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value) || Math.abs(value) > limit) throw new Error(`${name} must be a number from -${limit} to ${limit}.`);
  return value;
}

const lines = (text: string, separator: RegExp): string[] => text.split(separator).map((line) => line.trim()).filter((line) => line !== '');

function LocationForm({ location }: { location: SettingsData['location'] }) {
  const [lat, setLat] = useState(location.lat === null ? '' : String(location.lat));
  const [lon, setLon] = useState(location.lon === null ? '' : String(location.lon));

  return (
    <SettingForm
      title="Location"
      hint="Where the frame hangs, for the weather. Latitude and longitude, in degrees. Two decimals are enough (about a kilometre), and that is all that is kept."
      button="Save location"
      savedText="Location saved."
      onSave={async () => {
        const value = { lat: coordinate(lat, 'Latitude', 90), lon: coordinate(lon, 'Longitude', 180) };
        if ((value.lat === null) !== (value.lon === null)) throw new Error('Enter both latitude and longitude, or leave both empty.');
        await saveSetting('location', value);
      }}
    >
      <div class="pair">
        <label class="field">
          Latitude
          <input type="text" inputMode="decimal" value={lat} autoComplete="off" placeholder="12.34" onInput={(e) => setLat(e.currentTarget.value)} />
        </label>
        <label class="field">
          Longitude
          <input type="text" inputMode="decimal" value={lon} autoComplete="off" placeholder="-98.77" onInput={(e) => setLon(e.currentTarget.value)} />
        </label>
      </div>
    </SettingForm>
  );
}

function TimezoneForm({ timezone }: { timezone: string }) {
  const [zone, setZone] = useState(timezone);
  const zones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];

  return (
    <SettingForm
      title="Time zone"
      hint="Days on the fridge start and end here."
      button="Save time zone"
      savedText="Time zone saved."
      onSave={async () => {
        setZone(await saveSetting('timezone', zone.trim()));
      }}
    >
      <label class="field">
        Time zone
        <input type="text" list="zones" value={zone} required autoCapitalize="off" autoComplete="off" spellcheck={false} onInput={(e) => setZone(e.currentTarget.value)} />
      </label>
      <datalist id="zones">{zones.map((z) => <option key={z} value={z} />)}</datalist>
    </SettingForm>
  );
}

/**
 * The email-in address: shown with a copy button and "New address", or, while email-in is off, a
 * domain field and "Turn on email-in". The Worker makes the address from random bits; one stored
 * before that (typed in, so maybe guessable) still works, and is flagged as weak.
 */
function PhotoAddress({ address, onChange }: { address: string | null; onChange(address: string): void }) {
  const { busy, error, run } = useAction();
  const [domain, setDomain] = useState('');
  const [copied, setCopied] = useState<string | null>(null);

  const generate = (body: { domain?: string }) =>
    run(async () => {
      setCopied(null);
      onChange((await api.post<{ photoAddress: string }>('/api/app/settings/photo-address', body)).photoAddress);
    });

  function renew() {
    if (!confirm('Make a new address? The old one stops working at once, so anyone who emails photos needs the new one.')) return;
    void generate({});
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied('Copied.');
    } catch {
      setCopied('Could not copy. Press and hold the address to copy it.');
    }
  }

  return (
    <Section
      title="Email photos to the fridge"
      hint="This address works like a password. Route exactly this address to the Worker in Email Routing, with no catch-all. Making a new one turns the old one off."
    >
      {address !== null ? (
        <>
          <p class="address">{address}</p>
          {!isGeneratedPhotoAddress(address) && <p class="meta bad">Weak: make a new one. This address was typed in, so it may be easy to guess.</p>}
          <div class="actions">
            <button type="button" class="btn small" onClick={() => void copy(address)}>Copy</button>
            <button type="button" class="btn small" disabled={busy} onClick={renew}>New address</button>
          </div>
          {copied && <p role="status">{copied}</p>}
        </>
      ) : (
        <form
          class="form"
          onSubmit={(event) => {
            event.preventDefault();
            void generate({ domain: domain.trim() });
          }}
        >
          <p class="status">Email-in is off.</p>
          <label class="field">
            Domain
            <input
              type="text"
              inputMode="url"
              value={domain}
              required
              autoCapitalize="off"
              autoComplete="off"
              autoCorrect="off"
              spellcheck={false}
              placeholder="example.com"
              onInput={(e) => setDomain(e.currentTarget.value)}
            />
          </label>
          <button type="submit" class="btn primary" disabled={busy}>Turn on email-in</button>
        </form>
      )}
      <ErrorLine message={error} />
    </Section>
  );
}

function SendersForm({ senders }: { senders: string[] }) {
  const [text, setText] = useState(senders.join('\n'));

  return (
    <SettingForm
      title="Photo senders"
      hint="Only photos emailed from these addresses are accepted. One address per line."
      button="Save senders"
      savedText="Senders saved."
      onSave={async () => {
        setText((await saveSetting('photoSenders', lines(text, /[\s,;]+/))).join('\n'));
      }}
    >
      <label class="field">
        Allowed senders
        <textarea rows={4} value={text} autoCapitalize="off" autoCorrect="off" spellcheck={false} onInput={(e) => setText(e.currentTarget.value)} />
      </label>
    </SettingForm>
  );
}

type SmsSender = SettingsData['smsSenders'][number];

/**
 * Text a note: the household's Telnyx number, then the phones allowed to text it (with the name the
 * byline shows). Two forms, each saved on its own. The server normalizes phones, so the boxes show its answer.
 */
function TextANote({ number, senders }: { number: string | null; senders: SmsSender[] }) {
  const [numberText, setNumberText] = useState(number ?? '');
  const [rows, setRows] = useState<SmsSender[]>(senders);

  const setRow = (index: number, change: Partial<SmsSender>) =>
    setRows((current) => current.map((row, i) => (i === index ? { ...row, ...change } : row)));

  return (
    <>
      <SettingForm
        title="Text a note"
        hint="The number notes are texted to, with the country code, such as +15550100000. Leave it empty to turn texting off."
        button="Save number"
        savedText="Number saved."
        onSave={async () => {
          setNumberText((await saveSetting<string | null>('smsNumber', numberText.trim() === '' ? null : numberText.trim())) ?? '');
        }}
      >
        <label class="field">
          Number notes are texted to
          <input type="tel" inputMode="tel" value={numberText} autoComplete="off" placeholder="+15550100000" onInput={(e) => setNumberText(e.currentTarget.value)} />
        </label>
      </SettingForm>
      <SettingForm
        title="Who can text a note"
        hint="Only these numbers can put a note on the fridge. Texts from any other number are ignored."
        button="Save texters"
        savedText="Texters saved."
        onSave={async () => {
          const at = rows.flatMap((row, i) => (row.phone.trim() !== '' || row.name.trim() !== '' ? [i] : []));
          const filled = at.map((i) => rows[i]!);
          const unnamed = at.find((i) => rows[i]!.name.trim() === '');
          if (unnamed !== undefined) throw new Error(`Name ${unnamed + 1} is needed.`);
          const unnumbered = at.find((i) => rows[i]!.phone.trim() === '');
          if (unnumbered !== undefined) throw new Error(`Phone ${unnumbered + 1} is needed.`);
          try {
            setRows(await saveSetting('smsSenders', filled));
          } catch (err) {
            throw senderMessage(err, at);
          }
        }}
      >
        {rows.map((row, i) => (
          <div class="pair" key={i}>
            <label class="field">
              {`Phone ${i + 1}`}
              <input type="tel" inputMode="tel" value={row.phone} autoComplete="off" placeholder="+15550100001" onInput={(e) => setRow(i, { phone: e.currentTarget.value })} />
            </label>
            <label class="field">
              {`Name ${i + 1}`}
              <input type="text" value={row.name} maxLength={20} autoComplete="off" placeholder="Alex" onInput={(e) => setRow(i, { name: e.currentTarget.value })} />
            </label>
            <button type="button" class="btn small" onClick={() => setRows((current) => current.filter((_, j) => j !== i))}>
              {`Remove sender ${i + 1}`}
            </button>
          </div>
        ))}
        <button type="button" class="btn small" onClick={() => setRows((current) => [...current, { phone: '', name: '' }])}>Add sender</button>
      </SettingForm>
    </>
  );
}

function FilmingNamesForm({ names }: { names: string[] }) {
  const [text, setText] = useState(names.join('\n'));

  return (
    <SettingForm
      title="Filming names"
      hint="Names that may show on camera in Filming mode. These must match the names on the People page exactly, spelling and capitals included. If you rename a person, change their name here too, or they drop out of Filming mode."
      button="Save names"
      savedText="Names saved."
      onSave={async () => {
        setText((await saveSetting('filmingNames', lines(text, /\n/))).join('\n'));
      }}
    >
      <label class="field">
        Names allowed on camera
        <textarea rows={3} value={text} autoCorrect="off" spellcheck={false} onInput={(e) => setText(e.currentTarget.value)} />
      </label>
    </SettingForm>
  );
}

function FilmingSwitch({ until, onChange }: { until: string | null; onChange(until: string | null): void }) {
  const { busy, error, run } = useAction();
  const now = useNow();
  const left = formatTimeLeft(until, now);
  const on = left !== null;

  const toggle = () =>
    run(async () => onChange((await api.post<{ filmingUntil: string | null }>('/api/app/filming', { on: !on })).filmingUntil));

  return (
    <Section
      title="Filming mode"
      hint="Shows only the filming calendar and the demo photos, and hides locations, photo senders and other people's names. It turns itself off after 4 hours."
    >
      <p class={`status${on ? ' on' : ''}`}>{on ? `Filming mode is on. ${left} left.` : 'Filming mode is off.'}</p>
      <button type="button" class={`btn${on ? '' : ' primary'}`} disabled={busy} onClick={toggle}>{on ? 'Turn off' : 'Turn on'}</button>
      <ErrorLine message={error} />
    </Section>
  );
}

function SyncNow() {
  const { busy, error, run } = useAction();
  const [started, setStarted] = useState(false);

  async function sync() {
    setStarted(false);
    const ok = await run(async () => {
      await api.post('/api/app/sync');
      return true;
    });
    if (ok) setStarted(true);
  }

  return (
    <Section title="Sync" hint="The calendars sync every two minutes by themselves.">
      <button type="button" class="btn" disabled={busy} onClick={sync}>Sync now</button>
      <ErrorLine message={error} />
      {started && <p role="status">Sync started. Changes reach the fridge within a minute or so.</p>}
    </Section>
  );
}

export function Settings() {
  const { data: settings, error, setData } = useLoad(() => api.get<SettingsData>('/api/app/settings'));

  return (
    <>
      <ErrorLine message={error} />
      {settings && (
        <>
          <FilmingSwitch until={settings.filmingUntil} onChange={(filmingUntil) => setData((s) => s && { ...s, filmingUntil })} />
          <SyncNow />
          <LocationForm location={settings.location} />
          <TimezoneForm timezone={settings.timezone} />
          <PhotoAddress address={settings.photoAddress} onChange={(photoAddress) => setData((s) => s && { ...s, photoAddress })} />
          <SendersForm senders={settings.photoSenders} />
          <TextANote number={settings.smsNumber} senders={settings.smsSenders} />
          <FilmingNamesForm names={settings.filmingNames} />
        </>
      )}
    </>
  );
}
