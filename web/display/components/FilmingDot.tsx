import { useDisplay } from '../context';

/**
 * PRD F12: "A small '●' tells [you] it's on." A small red dot while Filming mode is on, and nothing
 * otherwise. The top bar (Home, Week, Month), photo mode's strip and the night clock each show it,
 * so whatever the camera catches, the person filming can tell the screen is camera-safe.
 */
export function FilmingDot() {
  const { state } = useDisplay();
  if (!state.config.filming) return null;
  return <span class="filming-dot" role="img" aria-label="Filming mode on" />;
}
