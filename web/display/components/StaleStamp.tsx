import { ageLabel } from '../logic/format';

/** Older than this and the stamp turns amber (PRD F4). */
const STALE_AFTER_MS = 10 * 60_000;

/**
 * "Updated 3 min ago" in green, or in amber when the oldest successful calendar sync is more than 10
 * minutes old, or when there has not been one. It reads the age off the state's `lastSyncOkAt` and the
 * server clock, so it also turns amber when the frame has been offline that long: the last state is
 * all there is, and its age keeps growing.
 */
export function StaleStamp({ nowMs, syncedAt }: { nowMs: number; syncedAt: string | null }) {
  const at = syncedAt === null ? NaN : Date.parse(syncedAt);
  const known = Number.isFinite(at);
  const age = nowMs - at;
  const stale = !known || age > STALE_AFTER_MS;
  return (
    <div class={stale ? 'stamp stale' : 'stamp'}>
      <i class="stamp-dot" aria-hidden="true" />
      {known ? `Updated ${ageLabel(age)}` : 'Not updated yet'}
    </div>
  );
}
