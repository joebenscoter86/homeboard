import { useDisplay } from '../context';
import { FilmingDot } from './FilmingDot';
import { PersonChips } from './PersonChips';
import { StaleStamp } from './StaleStamp';

export interface TopBarProps {
  /** The person the days are filtered to, or null for everyone. */
  selected: string | null;
  onSelect(id: string | null): void;
  /** Server time. */
  nowMs: number;
  /** What the view is showing ("October 2026"), beside the stamp. Home has none. */
  title?: string;
}

/** The people chips and the stamp along the top of Home, Week and Month, with the Filming dot while it is on. */
export function TopBar({ selected, onSelect, nowMs, title }: TopBarProps) {
  const { state } = useDisplay();
  return (
    <header class="top">
      <PersonChips people={state.people} selected={selected} onSelect={onSelect} />
      <div class="top-end">
        <FilmingDot />
        {title !== undefined && <h2 class="view-title">{title}</h2>}
        <StaleStamp nowMs={nowMs} syncedAt={state.lastSyncOkAt} />
      </div>
    </header>
  );
}
