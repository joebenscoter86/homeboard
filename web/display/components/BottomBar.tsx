/** What the bottom bar does is up to the shell (the Add sheet, the other views, photos); without a handler a button does nothing. */
export interface BarProps {
  onAdd?(): void;
  onDays?(): void;
  onWeek?(): void;
  onMonth?(): void;
  onPhotos?(): void;
}

export interface BottomBarProps extends BarProps {
  /** The view being shown: its button is marked. */
  current: 'home' | 'week' | 'month';
}

/** The row of buttons along the bottom of Home, Week and Month. */
export function BottomBar({ current, onAdd, onDays, onWeek, onMonth, onPhotos }: BottomBarProps) {
  const mark = (view: BottomBarProps['current']) =>
    current === view ? { class: 'btn sel', 'aria-current': 'page' as const } : { class: 'btn' };
  return (
    <nav class="bottom" aria-label="Views">
      <button type="button" class="btn primary" onClick={onAdd}>+ Add</button>
      <button type="button" {...mark('home')} onClick={onDays}>Days</button>
      <button type="button" {...mark('week')} onClick={onWeek}>Week</button>
      <button type="button" {...mark('month')} onClick={onMonth}>Month</button>
      <button type="button" class="btn" onClick={onPhotos}>Photos</button>
    </nav>
  );
}
