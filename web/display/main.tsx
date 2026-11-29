import { render } from 'preact';
// Bundled, so the display asks no one but its own Worker for anything (no Google Fonts).
import '@fontsource/figtree/latin-400.css';
import '@fontsource/figtree/latin-500.css';
import '@fontsource/figtree/latin-600.css';
import '@fontsource/figtree/latin-700.css';
import '@fontsource/fraunces/latin-300.css';
import '@fontsource/fraunces/latin-500.css';
import { App } from './App';
import { devOverrides } from './devOverrides';
import { registerServiceWorker } from './swClient';
import './styles.css';

// First, so a page whose first render fails is still under the worker and gets its offline cache.
registerServiceWorker();
// Dev server only: a fake kiosk, and `?now=` for the clock. Not in a production build.
const devClock = import.meta.env.DEV ? devOverrides() : null;
render(<App clock={devClock ?? undefined} />, document.getElementById('root')!);
