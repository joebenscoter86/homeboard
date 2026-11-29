// Devices: arm pairing and approve a frame's pairing code, see how each frame is doing (last seen,
// temperature, uptime, a 7-day soak summary) and cut one off.
//
// A frame can ask to pair only after "Pair a frame" here opens a 10-minute window (src/routes/pair.ts),
// and approving its code closes it again. While the window is open the page shows who is asking and
// from where, so a code that did not come from the kitchen stands out.
import { useEffect, useState } from 'preact/hooks';
import { api } from '../api';
import { formatTimeLeft, formatUptime, timeAgo } from '../format';
import type { Device, PairingState, PendingPairing, SoakSummary } from '../types';
import { ErrorLine, Section, useAction, useLoad } from '../ui';

const SOAK_DAYS = 7;
/** How often the open pairing window is read again, for the time left and new frames asking. */
const PAIRING_POLL_MS = 5_000;
/** A heartbeat older than this is shown with its age, as the temperature and uptime are no longer current. */
const STALE_HEARTBEAT_MS = 5 * 60_000;

const temperature = (celsius: number | null | undefined): string => (celsius == null ? '—' : `${celsius.toFixed(1)} °C`);
const shortDate = (iso: string): string => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/** A country code as its name in the phone's language ("United States"), or the code if there is none. */
function countryName(code: string): string {
  try {
    return new Intl.DisplayNames(undefined, { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** "United States, Example Broadband": where a pairing request came from, as far as it is known. */
const origin = ({ country, network }: PendingPairing): string =>
  [country === null ? null : countryName(country), network].filter((part) => part !== null).join(', ') || 'an unknown network';

function PairForm({ onPaired }: { onPaired(name: string): void }) {
  const { busy, error, run } = useAction();
  const [code, setCode] = useState('');
  const [name, setName] = useState('');

  async function submit(event: Event) {
    event.preventDefault();
    const trimmed = name.trim();
    const ok = await run(async () => {
      await api.post('/api/app/devices/approve', { code: code.trim().toUpperCase(), name: trimmed });
      return true;
    });
    if (ok) {
      setCode('');
      setName('');
      onPaired(trimmed);
    }
  }

  return (
    <form class="form" onSubmit={submit}>
      <label class="field">
        Pairing code
        <input
          class="code"
          type="text"
          value={code}
          maxLength={6}
          required
          autoCapitalize="characters"
          autoComplete="off"
          autoCorrect="off"
          spellcheck={false}
          onInput={(e) => setCode(e.currentTarget.value)}
        />
      </label>
      <label class="field">
        Frame name
        <input type="text" value={name} maxLength={40} required autoComplete="off" placeholder="Kitchen" onInput={(e) => setName(e.currentTarget.value)} />
      </label>
      <button type="submit" class="btn primary" disabled={busy}>Approve</button>
      <ErrorLine message={error} />
    </form>
  );
}

/**
 * "Pair a frame": arms pairing, then shows the time left, the frames asking (when and where from) and
 * the form that approves the code read off the frame. The form stays while a frame is still asking,
 * even once the window has run out, as its code is good for 10 minutes from when it asked.
 */
function PairSection({ onPaired }: { onPaired(): void }) {
  const { data: state, error: loadError, reload, setData } = useLoad(() => api.get<PairingState>('/api/app/devices/pairing'));
  const { busy, error, run } = useAction();
  const [paired, setPaired] = useState<string | null>(null);
  const now = Date.now();
  const left = formatTimeLeft(state?.armedUntil ?? null, now);
  const pending = state?.pending ?? [];
  const open = left !== null || pending.length > 0;

  useEffect(() => {
    if (!open) return undefined;
    const timer = setInterval(() => void reload(), PAIRING_POLL_MS);
    return () => clearInterval(timer);
  }, [open, reload]);

  const arm = () =>
    run(async () => {
      setPaired(null);
      const { armedUntil } = await api.post<{ armedUntil: string }>('/api/app/devices/arm');
      setData((current) => ({ armedUntil, pending: current?.pending ?? [] }));
    });

  return (
    <Section
      title="Pair a frame"
      hint="Tap Pair a frame, and within 10 seconds a frame that is not paired shows a 6-character code. Enter that code here and give the frame a name. Pairing stays open for 10 minutes, or until a code is approved."
    >
      {left !== null ? (
        <p class="status on">Pairing is open. {left} left.</p>
      ) : (
        <button type="button" class="btn primary" disabled={busy} onClick={arm}>Pair a frame</button>
      )}
      <ErrorLine message={error ?? loadError} />
      {pending.length > 0 && (
        <ul class="cards" aria-label="Frames asking to pair">
          {pending.map((pairing, i) => (
            <li key={`${pairing.createdAt}-${i}`} class="card">
              A frame asked {timeAgo(pairing.createdAt, now)} from {origin(pairing)}.
            </li>
          ))}
        </ul>
      )}
      {pending.length > 1 && (
        <p class="meta bad">More than one frame is asking. Enter only the code your own frame shows.</p>
      )}
      {open && (
        <PairForm
          onPaired={(name) => {
            setPaired(name);
            void reload();
            onPaired();
          }}
        />
      )}
      {paired && <p role="status">Paired {paired}. The frame signs in within a few seconds.</p>}
    </Section>
  );
}

function SoakStats({ soak }: { soak: SoakSummary }) {
  return (
    <div class="soak">
      <p class="meta">{shortDate(soak.from)} to {shortDate(soak.to)}</p>
      <dl class="stats">
        <div><dt>Heartbeats</dt><dd>{soak.heartbeats}</dd></div>
        <div><dt>Longest gap</dt><dd>{Math.round(soak.maxGapMin)} min</dd></div>
        <div><dt>Hottest</dt><dd>{temperature(soak.maxSocTempC)}</dd></div>
        <div><dt>Reboots</dt><dd>{soak.uptimeResets}</dd></div>
        <div><dt>Sync stalls</dt><dd>{soak.staleStretches}</dd></div>
      </dl>
    </div>
  );
}

function DeviceCard({ device, onRevoked }: { device: Device; onRevoked(): void }) {
  const { busy, error, run } = useAction();
  const [soak, setSoak] = useState<SoakSummary | null>(null);
  const now = Date.now();
  const beat = device.lastHeartbeat;
  const stale = beat !== null && now - Date.parse(beat.at) > STALE_HEARTBEAT_MS;

  const toggleSoak = () =>
    soak
      ? setSoak(null)
      : void run(async () => setSoak(await api.get<SoakSummary>(`/api/app/devices/${device.id}/soak?days=${SOAK_DAYS}`)));

  function revoke() {
    if (!confirm(`Revoke ${device.name}? It is cut off at its next request and has to be paired again.`)) return;
    void run(async () => {
      await api.post(`/api/app/devices/${device.id}/revoke`);
      onRevoked();
    });
  }

  return (
    <li class="card">
      <div class="row">
        <h3 class="grow">{device.name}</h3>
        {device.revokedAt && <span class="badge bad">Revoked {timeAgo(device.revokedAt, now)}</span>}
      </div>
      <dl class="stats">
        <div><dt>Last seen</dt><dd>{timeAgo(device.lastSeenAt, now)}</dd></div>
        <div>
          <dt>Temperature</dt>
          <dd>{temperature(beat?.socTempC)}</dd>
        </div>
        <div>
          <dt>Uptime</dt>
          <dd>{beat?.uptimeS == null ? '—' : formatUptime(beat.uptimeS)}</dd>
        </div>
      </dl>
      {stale && <p class="meta">Temperature and uptime as of {timeAgo(beat.at, now)}.</p>}
      {(device.appVersion || device.kioskVersion) && (
        <p class="meta">
          {device.appVersion && <span>Page {device.appVersion}</span>}
          {device.kioskVersion && <span>Kiosk {device.kioskVersion}</span>}
        </p>
      )}
      {soak && <SoakStats soak={soak} />}
      <ErrorLine message={error} />
      <div class="actions">
        <button type="button" class="btn small" disabled={busy} onClick={toggleSoak}>{SOAK_DAYS}-day soak</button>
        {!device.revokedAt && <button type="button" class="btn small danger" disabled={busy} onClick={revoke}>Revoke</button>}
      </div>
    </li>
  );
}

export function Devices() {
  const { data: devices, error, reload } = useLoad(async () => (await api.get<{ devices: Device[] }>('/api/app/devices')).devices);

  return (
    <>
      <PairSection onPaired={reload} />
      <Section title="Frames">
        <ErrorLine message={error} />
        {devices?.length === 0 && <p class="empty">No frames yet.</p>}
        <ul class="cards">
          {devices?.map((device) => <DeviceCard key={device.id} device={device} onRevoked={reload} />)}
        </ul>
      </Section>
    </>
  );
}
