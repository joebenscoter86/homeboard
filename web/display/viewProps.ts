import type { BarProps } from './components/BottomBar';
import type { PersonFilter } from './personFilter';

/** What the shell gives each of the views that share the chips and the bottom bar: Home, Week and Month. */
export interface ViewProps extends BarProps {
  /** The shell's choice of person; without it the view keeps its own. */
  personFilter?: PersonFilter;
}
