// The phone page: a tab bar over six small pages. The tab is the URL hash (/app/#devices), so there is
// no router, and the back button and a bookmark both work.
import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { Calendars } from './pages/Calendars';
import { Devices } from './pages/Devices';
import { Note } from './pages/Note';
import { People } from './pages/People';
import { Photos } from './pages/Photos';
import { Settings } from './pages/Settings';
import type { Person } from './types';

/** The calendars offer the people to pick from, so the one list is loaded by People and handed down. */
function PeopleAndCalendars() {
  const [people, setPeople] = useState<Person[] | undefined>(undefined);
  return (
    <>
      <People onLoaded={setPeople} />
      <Calendars people={people} />
    </>
  );
}

const icon = (paths: ComponentChildren) => (
  <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    {paths}
  </svg>
);

const TABS = [
  {
    id: 'photos', label: 'Photos', title: 'Photos', page: Photos,
    icon: icon(<><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="1.8" /><path d="M21 16l-5-5-9 9" /></>),
  },
  {
    id: 'note', label: 'Note', title: 'Note', page: Note,
    icon: icon(<><path d="M5 4h14v10l-6 6H5z" /><path d="M13 20v-6h6" /></>),
  },
  {
    id: 'people', label: 'People', title: 'People & calendars', page: PeopleAndCalendars,
    icon: icon(<><circle cx="9" cy="8" r="3.2" /><path d="M3 20c0-3.5 2.7-6 6-6s6 2.5 6 6" /><circle cx="17" cy="9" r="2.4" /><path d="M16.5 14.2c2.6.2 4.5 2.2 4.5 5.8" /></>),
  },
  {
    id: 'devices', label: 'Devices', title: 'Devices', page: Devices,
    icon: icon(<><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></>),
  },
  {
    id: 'settings', label: 'Settings', title: 'Settings', page: Settings,
    icon: icon(<><path d="M4 7h10M18 7h2M4 17h2M10 17h10" /><circle cx="16" cy="7" r="2" /><circle cx="8" cy="17" r="2" /></>),
  },
];

function useHash(): string {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const onChange = () => setHash(location.hash);
    addEventListener('hashchange', onChange);
    return () => removeEventListener('hashchange', onChange);
  }, []);
  return hash;
}

export function App() {
  const hash = useHash();
  const tab = TABS.find((t) => `#${t.id}` === hash) ?? TABS[0]!;
  const Page = tab.page;

  useEffect(() => {
    document.documentElement.scrollTop = 0; // a new tab starts at its top, as a new page would
  }, [tab.id]);

  return (
    <div class="app">
      <header class="top">Homeboard</header>
      <main>
        <h1>{tab.title}</h1>
        <Page key={tab.id} />
      </main>
      <nav class="tabs" aria-label="Pages">
        {TABS.map((t) => (
          <a key={t.id} href={`#${t.id}`} aria-current={t.id === tab.id ? 'page' : undefined}>
            {t.icon}
            <span>{t.label}</span>
          </a>
        ))}
      </nav>
    </div>
  );
}
