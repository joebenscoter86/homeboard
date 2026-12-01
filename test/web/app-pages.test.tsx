// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../web/app/App';
import { resizeToJpeg } from '../../web/app/resize';
import { Calendars } from '../../web/app/pages/Calendars';
import { Devices } from '../../web/app/pages/Devices';
import { Note } from '../../web/app/pages/Note';
import { People } from '../../web/app/pages/People';
import { Photos } from '../../web/app/pages/Photos';
import { Settings } from '../../web/app/pages/Settings';
import type { Calendar, Device, FridgeNote, PairingState, Person, Photo, Settings as SettingsData } from '../../web/app/types';

// jsdom has no canvas or HEIC decoder: the resize is covered by resize.test.ts. Here it just returns a JPEG blob.
vi.mock('../../web/app/resize', () => ({
  resizeToJpeg: vi.fn(async (file: File) => new Blob([`resized ${file.name}`], { type: 'image/jpeg' })),
}));

// ---- a fake Worker: routes by "METHOD /path", unknown routes answer 404 ----

interface Call { method: string; path: string; body: unknown }
type Reply = Response | object | undefined;
type Routes = Record<string, (call: Call) => Reply | Promise<Reply>>;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const failure = (error: string, status: number) => json({ error }, status);
const noContent = () => new Response(null, { status: 204 });

/** Installs the fake `fetch`; the returned list fills with every call the page makes. */
function fakeApi(routes: Routes): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    const call: Call = { method: init.method ?? 'GET', path, body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body };
    calls.push(call);
    const reply = await routes[`${call.method} ${call.path}`]?.(call);
    if (reply === undefined) return failure(`no fake for ${call.method} ${call.path}`, 404);
    return reply instanceof Response ? reply : json(reply);
  });
  return calls;
}

const sent = (calls: Call[], method: string, path: string) => calls.filter((c) => c.method === method && c.path === path);

const photo = (over: Partial<Photo> = {}): Photo => ({
  id: 'p1', source: 'upload', sender: null, width: 1067, height: 800, bytes: 214_000,
  addedAt: '2026-10-20T18:00:00.000Z', hidden: false, ...over,
});
const person = (over: Partial<Person> = {}): Person => ({ id: 'a', name: 'Alex', initial: 'A', color: '#4fb3a9', sort: 0, ...over });
const calendar = (over: Partial<Calendar> = {}): Calendar => ({
  id: 'c1', kind: 'google', source: 'family@example.com', label: 'Family', personId: null, role: 'events',
  writable: false, displayMode: 'full', lastOkAt: new Date().toISOString(), failingSince: null, lastError: null, ...over,
});
const device = (over: Partial<Device> = {}): Device => ({
  id: 'd1', name: 'Kitchen', createdAt: '2026-10-01T00:00:00.000Z', lastSeenAt: new Date().toISOString(),
  appVersion: '0.1.0', kioskVersion: '0.3.0', revokedAt: null, lastHeartbeat: null, ...over,
});
const settings = (over: Partial<SettingsData> = {}): SettingsData => ({
  timezone: 'America/Los_Angeles', location: { lat: null, lon: null }, filmingUntil: null, filmingNames: [], photoSenders: [],
  photoAddress: null, smsNumber: null, smsSenders: [], ...over,
});

const jpeg = (name: string) => new File(['x'], name, { type: 'image/jpeg' });
const type = (label: string | RegExp, value: string) => fireEvent.input(screen.getByLabelText(label), { target: { value } });
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

beforeEach(() => {
  sessionStorage.clear();
  vi.stubGlobal('confirm', vi.fn(() => true));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  location.hash = '';
});

describe('Photos', () => {
  const emptyLists: Routes = {
    'GET /api/app/photos': () => ({ photos: [] }),
    'GET /api/app/photo-ingest-log': () => ({ entries: [] }),
  };

  it('Photos page shows rejected reasons from the API', async () => {
    fakeApi({
      ...emptyLists,
      'POST /api/app/photos': (call) => {
        const name = ((call.body as FormData).get('file') as File).name;
        // 201 even when the file is refused, as the Worker answers.
        return json(name === 'bad.jpg' ? { added: 0, rejected: [{ name, reason: 'not a JPEG' }] } : { added: 1, rejected: [] }, 201);
      },
    });
    render(<Photos />);

    fireEvent.change(await screen.findByLabelText('Add photos'), { target: { files: [jpeg('good.jpg'), jpeg('bad.jpg')] } });

    expect(await screen.findByText(/not a JPEG/)).toBeTruthy();
    const rows = screen.getAllByRole('listitem').filter((row) => /\.jpg/.test(row.textContent ?? ''));
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringMatching(/good\.jpg.*Added/),
      expect.stringMatching(/bad\.jpg.*Not added: not a JPEG/),
    ]);
    expect(screen.getByRole('status').textContent).toBe('1 photo added, 1 not added.');
  });

  it('resizes each file and uploads them one per request, one after the other', async () => {
    let releaseFirst!: () => void;
    const firstReleased = new Promise<void>((resolve) => (releaseFirst = resolve));
    let photosListed = 0;
    let uploads = 0;
    const calls = fakeApi({
      'GET /api/app/photos': () => ({ photos: photosListed++ === 0 ? [] : [photo()] }),
      'GET /api/app/photo-ingest-log': () => ({ entries: [] }),
      'POST /api/app/photos': async () => {
        if (uploads++ === 0) await firstReleased;
        return json({ added: 1, rejected: [] }, 201);
      },
    });
    render(<Photos />);

    fireEvent.change(await screen.findByLabelText('Add photos'), { target: { files: [jpeg('IMG_1.HEIC'), jpeg('IMG_2.jpg')] } });

    await waitFor(() => expect(sent(calls, 'POST', '/api/app/photos')).toHaveLength(1));
    expect(screen.getByText(/Uploading/)).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sent(calls, 'POST', '/api/app/photos')).toHaveLength(1); // the second waits for the first
    releaseFirst();

    await screen.findByText('2 photos added.');
    const posts = sent(calls, 'POST', '/api/app/photos').map((c) => (c.body as FormData).getAll('file') as File[]);
    expect(posts.map((files) => files.map((f) => f.name))).toEqual([['IMG_1.jpg'], ['IMG_2.jpg']]);
    // What is sent is what resizeToJpeg made, not the picked file.
    expect(await Promise.all(posts.flat().map((f) => f.text()))).toEqual(['resized IMG_1.HEIC', 'resized IMG_2.jpg']);
    expect(vi.mocked(resizeToJpeg).mock.calls.map(([file]) => file.name)).toEqual(['IMG_1.HEIC', 'IMG_2.jpg']);
    expect(await screen.findByAltText('Photo')).toBeTruthy(); // the grid was reloaded
  });

  it('says so when a picture cannot be resized, and goes on with the next', async () => {
    vi.mocked(resizeToJpeg).mockRejectedValueOnce(new Error('This picture could not be read.'));
    const calls = fakeApi({
      ...emptyLists,
      'POST /api/app/photos': () => json({ added: 1, rejected: [] }, 201),
    });
    render(<Photos />);

    fireEvent.change(await screen.findByLabelText('Add photos'), { target: { files: [jpeg('broken.heic'), jpeg('fine.jpg')] } });

    expect(await screen.findByText(/Failed: This picture could not be read/)).toBeTruthy();
    expect(await screen.findByText('1 photo added, 1 not added.')).toBeTruthy();
    expect(sent(calls, 'POST', '/api/app/photos')).toHaveLength(1);
  });

  it('shows a failed upload and keeps going', async () => {
    let n = 0;
    fakeApi({
      ...emptyLists,
      'POST /api/app/photos': () => (n++ === 0 ? failure('the bucket is down', 500) : json({ added: 1, rejected: [] }, 201)),
    });
    render(<Photos />);

    fireEvent.change(await screen.findByLabelText('Add photos'), { target: { files: [jpeg('a.jpg'), jpeg('b.jpg')] } });

    expect(await screen.findByText(/Failed: The bucket is down/)).toBeTruthy();
    expect(await screen.findByText('1 photo added, 1 not added.')).toBeTruthy();
  });

  it('hides, marks as demo and deletes a photo', async () => {
    let photos = [photo()];
    const calls = fakeApi({
      'GET /api/app/photos': () => ({ photos }),
      'GET /api/app/photo-ingest-log': () => ({ entries: [] }),
      'PATCH /api/app/photos/p1': (call) => {
        const change = call.body as { hidden?: boolean; demo?: boolean };
        const [current] = photos as [Photo];
        photos = [{
          ...current,
          hidden: change.hidden ?? current.hidden,
          source: change.demo === undefined ? current.source : change.demo ? 'demo' : 'upload',
        }];
        return { photo: photos[0] };
      },
      'DELETE /api/app/photos/p1': () => {
        photos = [];
        return json({ deleted: true });
      },
    });
    render(<Photos />);

    expect(await screen.findByText('1067×800')).toBeTruthy();
    click('Hide');
    expect(await screen.findByRole('button', { name: 'Show' })).toBeTruthy();
    expect(screen.getByText('Hidden')).toBeTruthy();
    click('Mark as demo');
    expect(await screen.findByRole('button', { name: 'Not demo' })).toBeTruthy();
    expect(screen.getByText('Demo')).toBeTruthy();
    expect(sent(calls, 'PATCH', '/api/app/photos/p1').map((c) => c.body)).toEqual([{ hidden: true }, { demo: true }]);

    click('Delete');
    await waitFor(() => expect(screen.queryByAltText('Photo')).toBeNull());
    expect(sent(calls, 'DELETE', '/api/app/photos/p1')).toHaveLength(1);
  });

  it('keeps the photo when the delete is not confirmed', async () => {
    vi.stubGlobal('confirm', vi.fn(() => false));
    const calls = fakeApi({ 'GET /api/app/photos': () => ({ photos: [photo()] }), 'GET /api/app/photo-ingest-log': () => ({ entries: [] }) });
    render(<Photos />);

    await screen.findByAltText('Photo');
    click('Delete');

    expect(sent(calls, 'DELETE', '/api/app/photos/p1')).toHaveLength(0);
    expect(screen.getByAltText('Photo')).toBeTruthy();
  });

  it('offers no demo mark for a photo that came by email', async () => {
    fakeApi({
      'GET /api/app/photos': () => ({ photos: [photo({ id: 'e1', source: 'email', sender: 'sam@example.com' })] }),
      'GET /api/app/photo-ingest-log': () => ({ entries: [] }),
    });
    render(<Photos />);

    expect(await screen.findByText(/sam@example\.com/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Mark as demo' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows the email ingest log', async () => {
    fakeApi({
      'GET /api/app/photos': () => ({ photos: [] }),
      'GET /api/app/photo-ingest-log': () => ({
        entries: [{ id: 2, at: '2026-10-21T10:00:00.000Z', source: 'email', sender: 'stranger@example.com', outcome: 'rejected', detail: 'sender not allowed' }],
      }),
    });
    render(<Photos />);

    expect(await screen.findByText(/Email log \(1\)/)).toBeTruthy();
    expect(screen.getByText(/sender not allowed/)).toBeTruthy();
    expect(screen.getByText(/stranger@example\.com/)).toBeTruthy();
  });
});

describe('Note', () => {
  it('posts a note with its lifetime and lists it, and clears it (a 204 with no body)', async () => {
    let notes: FridgeNote[] = [];
    const calls = fakeApi({
      'GET /api/app/notes': () => ({ notes }),
      'POST /api/app/notes': (call) => {
        const { text } = call.body as { text: string };
        const note = { id: 'n1', text, author: 'alex', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 4 * 3_600_000).toISOString(), doneAt: null, doneBy: null };
        notes = [note];
        return json({ note }, 201);
      },
      'DELETE /api/app/notes/n1': () => {
        notes = [];
        return noContent();
      },
    });
    render(<Note />);

    await screen.findByText('Nothing on the fridge right now.');
    type('Note', "Dinner's in the oven");
    fireEvent.change(screen.getByLabelText('Stays for'), { target: { value: '4' } });
    click('Post note');

    expect(await screen.findByText("Dinner's in the oven")).toBeTruthy();
    expect(sent(calls, 'POST', '/api/app/notes')[0]!.body).toEqual({ text: "Dinner's in the oven", expiresInH: 4 });
    expect((screen.getByLabelText('Note') as HTMLTextAreaElement).value).toBe('');

    click('Clear');
    expect(await screen.findByText('Nothing on the fridge right now.')).toBeTruthy();
    expect(sent(calls, 'DELETE', '/api/app/notes/n1')).toHaveLength(1);
  });

  it('will not post an empty note or one over 140 characters', async () => {
    fakeApi({ 'GET /api/app/notes': () => ({ notes: [] }) });
    render(<Note />);
    await screen.findByText('Nothing on the fridge right now.');
    const post = screen.getByRole('button', { name: 'Post note' }) as HTMLButtonElement;

    expect(post.disabled).toBe(true);
    type('Note', 'x'.repeat(140));
    await waitFor(() => expect(post.disabled).toBe(false));
    expect(screen.getByText('140/140')).toBeTruthy();
    type('Note', 'x'.repeat(141));
    await waitFor(() => expect(post.disabled).toBe(true));
  });

  describe('done and undo', () => {
    const fridgeNote = (over: Partial<FridgeNote> = {}): FridgeNote => ({
      id: 'n1', text: 'Milk', author: 'alex', createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 4 * 3_600_000).toISOString(), doneAt: null, doneBy: null, ...over,
    });
    const doneTwoHoursAgo = (over: Partial<FridgeNote> = {}) =>
      fridgeNote({ doneAt: new Date(Date.now() - 2 * 3_600_000).toISOString(), doneBy: 'alex', ...over });

    it('marks a new note done, then fetches the list again', async () => {
      let notes = [fridgeNote()];
      const calls = fakeApi({
        'GET /api/app/notes': () => ({ notes }),
        'POST /api/app/notes/n1/done': () => {
          notes = [doneTwoHoursAgo()];
          return noContent();
        },
      });
      render(<Note />);

      await screen.findByText('Milk');
      expect(screen.getByRole('button', { name: 'Clear' })).toBeTruthy();
      click('Done');
      expect(await screen.findByRole('button', { name: 'Undo' })).toBeTruthy();
      expect(sent(calls, 'POST', '/api/app/notes/n1/done')).toHaveLength(1);
      expect(sent(calls, 'GET', '/api/app/notes')).toHaveLength(2);
    });

    it('shows a done note struck through with who, when and how long is left', async () => {
      fakeApi({ 'GET /api/app/notes': () => ({ notes: [doneTwoHoursAgo()] }) });
      render(<Note />);

      const text = await screen.findByText('Milk');
      expect(text.closest('li')?.className).toContain('done');
      expect(screen.getByText('Done by alex · 2 h ago')).toBeTruthy();
      expect(screen.getByText('leaves the fridge in 22 h')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Clear' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();
    });

    it('leaves out the name when no one is recorded', async () => {
      fakeApi({ 'GET /api/app/notes': () => ({ notes: [doneTwoHoursAgo({ doneBy: null })] }) });
      render(<Note />);
      expect(await screen.findByText('Done · 2 h ago')).toBeTruthy();
    });

    it('undoes a done note, then fetches the list again', async () => {
      let notes = [doneTwoHoursAgo()];
      const calls = fakeApi({
        'GET /api/app/notes': () => ({ notes }),
        'POST /api/app/notes/n1/undone': () => {
          notes = [fridgeNote()];
          return noContent();
        },
      });
      render(<Note />);

      await screen.findByText('Milk');
      click('Undo');
      expect(await screen.findByRole('button', { name: 'Done' })).toBeTruthy();
      expect(sent(calls, 'POST', '/api/app/notes/n1/undone')).toHaveLength(1);
      expect(sent(calls, 'GET', '/api/app/notes')).toHaveLength(2);
    });

    it('fetches the list again, with no error, when the note is already gone (404)', async () => {
      let notes = [fridgeNote()];
      const calls = fakeApi({
        'GET /api/app/notes': () => ({ notes }),
        'POST /api/app/notes/n1/done': () => {
          notes = [];
          return failure('unknown note', 404);
        },
      });
      render(<Note />);

      await screen.findByText('Milk');
      click('Done');
      expect(await screen.findByText('Nothing on the fridge right now.')).toBeTruthy();
      expect(screen.queryByText(/unknown note/i)).toBeNull();
      expect(sent(calls, 'GET', '/api/app/notes')).toHaveLength(2);
    });

    it('fetches the list again when the page becomes visible', async () => {
      const calls = fakeApi({ 'GET /api/app/notes': () => ({ notes: [] }) });
      render(<Note />);
      await screen.findByText('Nothing on the fridge right now.');

      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
      fireEvent(document, new Event('visibilitychange'));
      await waitFor(() => expect(sent(calls, 'GET', '/api/app/notes')).toHaveLength(2));
    });

    it('tells the lifetime and done rule in the hint', async () => {
      fakeApi({ 'GET /api/app/notes': () => ({ notes: [] }) });
      render(<Note />);
      expect(await screen.findByText('It shows on the fridge until it runs out. Mark it done and it stays up, checked off, for a day.')).toBeTruthy();
    });
  });
});

describe('People', () => {
  it('adds, edits and deletes a person', async () => {
    let people: Person[] = [person()];
    const calls = fakeApi({
      'GET /api/app/people': () => ({ people }),
      'POST /api/app/people': (call) => {
        const created = { id: 'b', sort: 0, ...(call.body as object) } as Person;
        people = [...people, created];
        return json({ person: created }, 201);
      },
      'PUT /api/app/people/b': (call) => {
        people = people.map((p) => (p.id === 'b' ? { ...p, ...(call.body as object) } : p));
        return { person: people[1] };
      },
      'DELETE /api/app/people/b': () => {
        people = people.filter((p) => p.id !== 'b');
        return noContent();
      },
    });
    const onLoaded = vi.fn();
    render(<People onLoaded={onLoaded} />);

    await screen.findByText('Alex');
    click('Add person');
    type('Name', 'Sam');
    expect((screen.getByLabelText('Initial') as HTMLInputElement).value).toBe('S'); // follows the name until it is edited
    fireEvent.input(screen.getByLabelText('Color'), { target: { value: '#e8590c' } });
    click('Save');
    expect(await screen.findByText('Sam')).toBeTruthy();
    expect(sent(calls, 'POST', '/api/app/people')[0]!.body).toEqual({ name: 'Sam', initial: 'S', color: '#e8590c' });
    await waitFor(() => expect(onLoaded).toHaveBeenLastCalledWith([expect.objectContaining({ name: 'Alex' }), expect.objectContaining({ name: 'Sam' })]));

    click('Edit Sam');
    type('Name', 'Samantha');
    click('Save');
    expect(await screen.findByText('Samantha')).toBeTruthy();
    expect(sent(calls, 'PUT', '/api/app/people/b')[0]!.body).toEqual({ name: 'Samantha', initial: 'S', color: '#e8590c' });

    click('Edit Samantha');
    click('Delete');
    await waitFor(() => expect(screen.queryByText('Samantha')).toBeNull());
    expect(sent(calls, 'DELETE', '/api/app/people/b')).toHaveLength(1);
    await waitFor(() => expect(onLoaded).toHaveBeenLastCalledWith([expect.objectContaining({ name: 'Alex' })]));
  });

  it('shows the server\'s refusal', async () => {
    fakeApi({
      'GET /api/app/people': () => ({ people: [] }),
      'POST /api/app/people': () => failure('color must be a 6-digit hex color such as #e8590c', 400),
    });
    render(<People />);

    await screen.findByText('Nobody yet.');
    click('Add person');
    type('Name', 'Sam');
    click('Save');

    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Color must be a 6-digit hex color such as #e8590c');
  });
});

describe('Calendars', () => {
  const people = [person()];

  it('lists calendars without showing their source, and flags one that is not syncing', async () => {
    fakeApi({
      'GET /api/app/calendars': () => ({
        calendars: [
          calendar({ id: 'c1', label: 'Family', personId: 'a', writable: true }),
          calendar({ id: 'c2', kind: 'ics', label: 'School', source: 'https://example.com/secret-token.ics', failingSince: new Date(Date.now() - 3_600_000).toISOString(), lastError: '503' }),
        ],
      }),
    });
    render(<Calendars people={people} />);

    expect(await screen.findByText('School')).toBeTruthy();
    expect(document.body.textContent).not.toContain('secret-token');
    expect(document.body.textContent).not.toContain('family@example.com');
    expect(screen.getByText(/Not syncing since 1 h ago \(503\)/)).toBeTruthy();
    expect(screen.getByText(/Alex/)).toBeTruthy();
  });

  it('saves all seven fields and shows the server\'s 409 for a second writable calendar', async () => {
    const calls = fakeApi({
      'GET /api/app/calendars': () => ({ calendars: [calendar()] }),
      'PUT /api/app/calendars/c1': () => failure('another events calendar is already writable', 409),
    });
    render(<Calendars people={people} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Edit Family' }));
    fireEvent.change(screen.getByLabelText('Person'), { target: { value: 'a' } });
    fireEvent.change(screen.getByLabelText('On the fridge'), { target: { value: 'busy' } });
    fireEvent.click(screen.getByLabelText(/can add events/));
    click('Save');

    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Another events calendar is already writable');
    expect(sent(calls, 'PUT', '/api/app/calendars/c1')[0]!.body).toEqual({
      kind: 'google', source: 'family@example.com', label: 'Family', personId: 'a', role: 'events', writable: true, displayMode: 'busy',
    });
    expect(screen.getByLabelText('Calendar ID')).toBeTruthy(); // the form stays open to correct
  });

  it('sends no person for a calendar whose person was removed since the page loaded it', async () => {
    const calls = fakeApi({
      'GET /api/app/calendars': () => ({ calendars: [calendar({ personId: 'gone' })] }),
      'PUT /api/app/calendars/c1': (call) => ({ calendar: calendar(call.body as Partial<Calendar>) }),
    });
    render(<Calendars people={people} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Edit Family' }));
    click('Save');

    await waitFor(() => expect(sent(calls, 'PUT', '/api/app/calendars/c1')).toHaveLength(1));
    expect(sent(calls, 'PUT', '/api/app/calendars/c1')[0]!.body).toMatchObject({ personId: null });
  });

  it('waits for the people before it lists calendars, so editing one cannot drop its person', async () => {
    fakeApi({ 'GET /api/app/calendars': () => ({ calendars: [calendar({ personId: 'a' })] }) });
    const { rerender } = render(<Calendars people={undefined} />);

    await new Promise((resolve) => setTimeout(resolve, 20)); // the calendars have arrived by now
    expect(screen.queryByText('Family')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add calendar' })).toBeNull();

    rerender(<Calendars people={people} />);

    expect(await screen.findByText('Family')).toBeTruthy();
    expect(screen.getByText(/Alex/)).toBeTruthy();
  });

  it('adds an ICS feed, which cannot be writable', async () => {
    let calendars: Calendar[] = [];
    const calls = fakeApi({
      'GET /api/app/calendars': () => ({ calendars }),
      'POST /api/app/calendars': (call) => {
        const created = calendar({ id: 'c9', ...(call.body as object) } as Partial<Calendar>);
        calendars = [created];
        return json({ calendar: created }, 201);
      },
    });
    render(<Calendars people={people} />);

    await screen.findByText('No calendars yet.');
    click('Add calendar');
    fireEvent.click(screen.getByLabelText(/can add events/));
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'ics' } });
    expect((screen.getByLabelText(/can add events/) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText(/can add events/) as HTMLInputElement).checked).toBe(false);
    type('Feed URL', ' https://example.com/school.ics ');
    type('Name', 'School');
    click('Save');

    await screen.findByText('School');
    expect(sent(calls, 'POST', '/api/app/calendars')[0]!.body).toEqual({
      kind: 'ics', source: 'https://example.com/school.ics', label: 'School', personId: null, role: 'events', writable: false, displayMode: 'full',
    });
  });

  it('deletes a calendar after a confirmation', async () => {
    let calendars = [calendar()];
    const calls = fakeApi({
      'GET /api/app/calendars': () => ({ calendars }),
      'DELETE /api/app/calendars/c1': () => {
        calendars = [];
        return noContent();
      },
    });
    render(<Calendars people={people} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Edit Family' }));
    click('Delete');

    await screen.findByText('No calendars yet.');
    expect(sent(calls, 'DELETE', '/api/app/calendars/c1')).toHaveLength(1);
  });
});

describe('Devices', () => {
  const CLOSED: PairingState = { armedUntil: null, pending: [] };
  const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
  const pending = (over: Partial<PairingState['pending'][number]> = {}): PairingState['pending'][number] => ({
    createdAt: new Date(Date.now() - 2 * 60_000).toISOString(), expiresAt: inMinutes(8), country: 'US', network: 'Example Broadband', ...over,
  });

  it('arms pairing, shows the time left, and posts the code to approve', async () => {
    let devices: Device[] = [];
    let pairing: PairingState = CLOSED;
    const calls = fakeApi({
      'GET /api/app/devices': () => ({ devices }),
      'GET /api/app/devices/pairing': () => pairing,
      'POST /api/app/devices/arm': () => {
        pairing = { armedUntil: inMinutes(10), pending: [] };
        return { armedUntil: pairing.armedUntil };
      },
      'POST /api/app/devices/approve': () => {
        devices = [device()];
        pairing = CLOSED; // approving closes the window
        return { deviceId: 'd1' };
      },
    });
    render(<Devices />);

    await screen.findByText('No frames yet.');
    expect(screen.queryByLabelText('Pairing code')).toBeNull(); // nothing to approve until pairing is armed
    click('Pair a frame');

    expect(await screen.findByText('Pairing is open. 10 min left.')).toBeTruthy();
    expect(sent(calls, 'POST', '/api/app/devices/arm')).toHaveLength(1);
    type('Pairing code', 'abc234');
    type('Frame name', 'Kitchen');
    click('Approve');

    expect(await screen.findByText(/Paired Kitchen/)).toBeTruthy();
    expect(sent(calls, 'POST', '/api/app/devices/approve')[0]!.body).toEqual({ code: 'ABC234', name: 'Kitchen' });
    expect(await screen.findByRole('heading', { name: 'Kitchen' })).toBeTruthy(); // the list was reloaded
    // The window is closed again: the form goes, and "Pair a frame" is back for the next frame.
    await waitFor(() => expect(screen.queryByLabelText('Pairing code')).toBeNull());
    expect(screen.getByRole('button', { name: 'Pair a frame' })).toBeTruthy();
  });

  it('shows each frame asking, when and from where, without its code, and warns when more than one is', async () => {
    fakeApi({
      'GET /api/app/devices': () => ({ devices: [] }),
      'GET /api/app/devices/pairing': () => ({
        armedUntil: inMinutes(6),
        pending: [pending(), pending({ createdAt: new Date().toISOString(), country: null, network: 'AS64501' })],
      }),
    });
    render(<Devices />);

    expect(await screen.findByText('Pairing is open. 6 min left.')).toBeTruthy();
    const asking = within(screen.getByRole('list', { name: 'Frames asking to pair' }));
    expect(asking.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'A frame asked 2 min ago from United States, Example Broadband.',
      'A frame asked just now from AS64501.',
    ]);
    expect(screen.getByText(/More than one frame is asking/)).toBeTruthy();
    expect(screen.getByLabelText('Pairing code')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Pair a frame' })).toBeNull();
  });

  it('says so when it cannot tell where a frame asked from', async () => {
    fakeApi({
      'GET /api/app/devices': () => ({ devices: [] }),
      'GET /api/app/devices/pairing': () => ({ armedUntil: inMinutes(9), pending: [pending({ country: null, network: null })] }),
    });
    render(<Devices />);

    expect(await screen.findByText('A frame asked 2 min ago from an unknown network.')).toBeTruthy();
    expect(screen.queryByText(/More than one frame is asking/)).toBeNull();
  });

  it('keeps the form while a frame is still asking after the window has run out', async () => {
    fakeApi({
      'GET /api/app/devices': () => ({ devices: [] }),
      'GET /api/app/devices/pairing': () => ({ armedUntil: null, pending: [pending()] }),
    });
    render(<Devices />);

    expect(await screen.findByLabelText('Pairing code')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Pair a frame' })).toBeTruthy();
    expect(screen.queryByText(/Pairing is open/)).toBeNull();
  });

  it('shows the server\'s message for a code that is not valid', async () => {
    fakeApi({
      'GET /api/app/devices': () => ({ devices: [] }),
      'GET /api/app/devices/pairing': () => ({ armedUntil: inMinutes(10), pending: [] }),
      'POST /api/app/devices/approve': () => failure('unknown or expired code', 404),
    });
    render(<Devices />);

    await screen.findByText('No frames yet.');
    type('Pairing code', 'zzzzzz');
    type('Frame name', 'Hall');
    click('Approve');

    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Unknown or expired code');
  });

  it('shows last seen, temperature and uptime, and revokes a frame', async () => {
    let revoked: string | null = null;
    const calls = fakeApi({
      'GET /api/app/devices/pairing': () => CLOSED,
      'GET /api/app/devices': () => ({
        devices: [
          device({
            lastSeenAt: new Date(Date.now() - 2 * 60_000).toISOString(),
            lastHeartbeat: { at: new Date(Date.now() - 2 * 60_000).toISOString(), socTempC: 52.25, uptimeS: 3 * 86_400 + 4 * 3600 },
            revokedAt: revoked,
          }),
          device({ id: 'd2', name: 'Hallway', lastSeenAt: null, lastHeartbeat: null }),
        ],
      }),
      'POST /api/app/devices/d1/revoke': () => {
        revoked = new Date().toISOString();
        return { revoked: true };
      },
    });
    render(<Devices />);

    const kitchen = (await screen.findByRole('heading', { name: 'Kitchen' })).closest('li')!;
    expect(within(kitchen).getByText('2 min ago')).toBeTruthy();
    expect(within(kitchen).getByText('52.3 °C')).toBeTruthy();
    expect(within(kitchen).getByText('3 d 4 h')).toBeTruthy();
    const hallway = screen.getByRole('heading', { name: 'Hallway' }).closest('li')!;
    expect(within(hallway).getByText('never')).toBeTruthy();
    expect(within(hallway).getAllByText('—')).toHaveLength(2); // no temperature or uptime yet

    fireEvent.click(within(kitchen).getByRole('button', { name: 'Revoke' }));

    expect(await screen.findByText(/Revoked/)).toBeTruthy();
    expect(sent(calls, 'POST', '/api/app/devices/d1/revoke')).toHaveLength(1);
  });

  it('loads the 7-day soak summary of a frame', async () => {
    const calls = fakeApi({
      'GET /api/app/devices': () => ({ devices: [device()] }),
      'GET /api/app/devices/pairing': () => CLOSED,
      'GET /api/app/devices/d1/soak?days=7': () => ({
        deviceId: 'd1', from: '2026-10-15T00:00:00.000Z', to: '2026-10-22T00:00:00.000Z',
        heartbeats: 9_800, maxGapMin: 4, maxSocTempC: 61.5, uptimeResets: 1, staleStretches: 0,
      }),
    });
    render(<Devices />);

    fireEvent.click(await screen.findByRole('button', { name: '7-day soak' }));

    expect(await screen.findByText('9800')).toBeTruthy();
    expect(screen.getByText('4 min')).toBeTruthy();
    expect(screen.getByText('61.5 °C')).toBeTruthy();
    expect(sent(calls, 'GET', '/api/app/devices/d1/soak?days=7')).toHaveLength(1);
  });
});

describe('Settings', () => {
  const NAMES_WARNING = /match.*names.*exactly/i;

  it('saves location, time zone, photo senders and filming names', async () => {
    const calls = fakeApi({
      'GET /api/app/settings': () => settings({ photoSenders: ['old@example.com'] }),
      'PUT /api/app/settings/location': (call) => call.body as object,
      'PUT /api/app/settings/timezone': (call) => call.body as object,
      'PUT /api/app/settings/photoSenders': () => ({ value: ['sam@example.com', 'alex@example.com'] }),
      'PUT /api/app/settings/filmingNames': (call) => call.body as object,
    });
    render(<Settings />);

    await screen.findByDisplayValue('old@example.com');
    type('Latitude', '12.5');
    type('Longitude', '-45.25');
    click('Save location');
    await screen.findByText('Location saved.');
    type('Time zone', 'America/New_York');
    click('Save time zone');
    await screen.findByText('Time zone saved.');
    type('Allowed senders', 'Sam@Example.com\n\n alex@example.com');
    click('Save senders');
    await screen.findByText('Senders saved.');
    type('Names allowed on camera', 'Alex\nSam');
    click('Save names');
    await screen.findByText('Names saved.');

    expect(calls.filter((c) => c.method === 'PUT').map((c) => [c.path, c.body])).toEqual([
      ['/api/app/settings/location', { value: { lat: 12.5, lon: -45.25 } }],
      ['/api/app/settings/timezone', { value: 'America/New_York' }],
      ['/api/app/settings/photoSenders', { value: ['Sam@Example.com', 'alex@example.com'] }],
      ['/api/app/settings/filmingNames', { value: ['Alex', 'Sam'] }],
    ]);
    // The list as the server saved it (tidied) is what the box shows afterwards.
    expect((screen.getByLabelText('Allowed senders') as HTMLTextAreaElement).value).toBe('sam@example.com\nalex@example.com');
  });

  it('warns that filming names must match the people\'s names exactly', async () => {
    fakeApi({ 'GET /api/app/settings': () => settings({ filmingNames: ['Alex'] }) });
    render(<Settings />);

    expect(await screen.findByText(NAMES_WARNING)).toBeTruthy();
    expect((screen.getByLabelText('Names allowed on camera') as HTMLTextAreaElement).value).toBe('Alex');
  });

  it('refuses a half-filled or out-of-range location without asking the server', async () => {
    const calls = fakeApi({ 'GET /api/app/settings': () => settings() });
    render(<Settings />);

    await screen.findByLabelText('Latitude');
    type('Latitude', '12.5');
    click('Save location');
    expect((await screen.findByRole('alert')).textContent).toMatch(/both latitude and longitude/i);
    type('Longitude', '190');
    click('Save location');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/longitude.*-180.*180/i));
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(0);
  });

  it('shows the server\'s message when a setting is refused', async () => {
    fakeApi({
      'GET /api/app/settings': () => settings(),
      'PUT /api/app/settings/timezone': () => failure('timezone must be an IANA time zone name', 400),
    });
    render(<Settings />);

    await screen.findByLabelText('Time zone');
    type('Time zone', 'Mars/Olympus');
    click('Save time zone');

    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Timezone must be an IANA time zone name');
  });

  it('switches Filming mode on with the time left, and off again', async () => {
    const calls = fakeApi({
      'GET /api/app/settings': () => settings(),
      'POST /api/app/filming': (call) => ({ filmingUntil: (call.body as { on: boolean }).on ? new Date(Date.now() + 4 * 3_600_000).toISOString() : null }),
    });
    render(<Settings />);

    expect(await screen.findByText('Filming mode is off.')).toBeTruthy();
    click('Turn on');
    expect(await screen.findByText('Filming mode is on. 4 h left.')).toBeTruthy();
    click('Turn off');
    expect(await screen.findByText('Filming mode is off.')).toBeTruthy();
    expect(sent(calls, 'POST', '/api/app/filming').map((c) => c.body)).toEqual([{ on: true }, { on: false }]);
  });

  it('shows Filming mode as already on, from the stored time', async () => {
    fakeApi({ 'GET /api/app/settings': () => settings({ filmingUntil: new Date(Date.now() + 90 * 60_000).toISOString() }) });
    render(<Settings />);

    expect(await screen.findByText('Filming mode is on. 1 h 30 min left.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Turn off' })).toBeTruthy();
  });

  it('treats a filming time in the past as off', async () => {
    fakeApi({ 'GET /api/app/settings': () => settings({ filmingUntil: new Date(Date.now() - 60_000).toISOString() }) });
    render(<Settings />);

    expect(await screen.findByText('Filming mode is off.')).toBeTruthy();
  });

  describe('the email-in address', () => {
    const GENERATED = `fridge-${'k'.repeat(26)}@example.com`;
    const HINT = 'This address works like a password. Route exactly this address to the Worker in Email Routing, with no catch-all. Making a new one turns the old one off.';

    it('with none set, takes a domain and turns email-in on with the address the Worker makes', async () => {
      const calls = fakeApi({
        'GET /api/app/settings': () => settings(),
        'POST /api/app/settings/photo-address': () => ({ photoAddress: GENERATED }),
      });
      render(<Settings />);

      expect(await screen.findByText('Email-in is off.')).toBeTruthy();
      expect(screen.getByText(HINT)).toBeTruthy();
      type('Domain', ' example.com ');
      click('Turn on email-in');

      expect(await screen.findByText(GENERATED)).toBeTruthy();
      expect(sent(calls, 'POST', '/api/app/settings/photo-address').map((c) => c.body)).toEqual([{ domain: 'example.com' }]);
      expect(screen.queryByLabelText('Domain')).toBeNull();
      expect(screen.queryByText(/Weak/)).toBeNull();
      // Nothing goes through the generic update, which no longer takes an address.
      expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(0);
    });

    it('shows the address with Copy, and New address replaces it after a confirmation', async () => {
      const writeText = vi.fn(async () => {});
      vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
      const next = `fridge-${'m'.repeat(26)}@example.com`;
      const calls = fakeApi({
        'GET /api/app/settings': () => settings({ photoAddress: GENERATED }),
        'POST /api/app/settings/photo-address': () => ({ photoAddress: next }),
      });
      render(<Settings />);

      expect(await screen.findByText(GENERATED)).toBeTruthy();
      expect(screen.getByText(HINT)).toBeTruthy();
      expect(screen.queryByText(/Weak/)).toBeNull();
      click('Copy');
      expect(await screen.findByText('Copied.')).toBeTruthy();
      expect(writeText).toHaveBeenCalledWith(GENERATED);

      vi.mocked(confirm).mockReturnValueOnce(false);
      click('New address');
      expect(sent(calls, 'POST', '/api/app/settings/photo-address')).toHaveLength(0);

      click('New address');
      expect(await screen.findByText(next)).toBeTruthy();
      expect(screen.queryByText(GENERATED)).toBeNull();
      expect(sent(calls, 'POST', '/api/app/settings/photo-address').map((c) => c.body)).toEqual([{}]);
    });

    it('flags a typed-in address as weak, and New address makes a generated one', async () => {
      fakeApi({
        'GET /api/app/settings': () => settings({ photoAddress: 'photos@example.com' }),
        'POST /api/app/settings/photo-address': () => ({ photoAddress: GENERATED }),
      });
      render(<Settings />);

      expect(await screen.findByText('photos@example.com')).toBeTruthy();
      expect(screen.getByText(/^Weak: make a new one/)).toBeTruthy();
      click('New address');

      expect(await screen.findByText(GENERATED)).toBeTruthy();
      expect(screen.queryByText(/Weak/)).toBeNull();
    });

    it('shows the server\'s message for a domain it refuses', async () => {
      fakeApi({
        'GET /api/app/settings': () => settings(),
        'POST /api/app/settings/photo-address': () => failure('domain must be a domain name, such as example.com', 400),
      });
      render(<Settings />);

      await screen.findByLabelText('Domain');
      type('Domain', 'localhost');
      click('Turn on email-in');

      expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Domain must be a domain name, such as example.com');
      expect(screen.getByText('Email-in is off.')).toBeTruthy();
    });
  });

  describe('Text a note', () => {
    const EXPLAINER = 'Only these numbers can put a note on the fridge. Texts from any other number are ignored.';

    it('shows the number, the sender rows, "Add sender" and the explanation', async () => {
      fakeApi({
        'GET /api/app/settings': () => settings({ smsNumber: '+15550100000', smsSenders: [{ phone: '+15550100001', name: 'Alex' }] }),
      });
      render(<Settings />);

      expect(await screen.findByDisplayValue('+15550100000')).toBeTruthy();
      expect(screen.getByLabelText('Phone 1')).toHaveProperty('value', '+15550100001');
      expect(screen.getByLabelText('Name 1')).toHaveProperty('value', 'Alex');
      expect(screen.getByRole('button', { name: 'Add sender' })).toBeTruthy();
      expect(screen.getByText(EXPLAINER)).toBeTruthy();
    });

    it('saves the number', async () => {
      const calls = fakeApi({
        'GET /api/app/settings': () => settings(),
        'PUT /api/app/settings/smsNumber': () => ({ value: '+15550100000' }),
      });
      render(<Settings />);

      await screen.findByLabelText('Number notes are texted to');
      type('Number notes are texted to', '555-010-0000');
      click('Save number');

      await screen.findByText('Number saved.');
      expect(sent(calls, 'PUT', '/api/app/settings/smsNumber').map((c) => c.body)).toEqual([{ value: '555-010-0000' }]);
      expect(screen.getByLabelText('Number notes are texted to')).toHaveProperty('value', '+15550100000');
    });

    it('turns texting off when the number is cleared', async () => {
      const calls = fakeApi({
        'GET /api/app/settings': () => settings({ smsNumber: '+15550100000' }),
        'PUT /api/app/settings/smsNumber': () => ({ value: null }),
      });
      render(<Settings />);

      await screen.findByDisplayValue('+15550100000');
      type('Number notes are texted to', ' ');
      click('Save number');

      await screen.findByText('Number saved.');
      expect(sent(calls, 'PUT', '/api/app/settings/smsNumber').map((c) => c.body)).toEqual([{ value: null }]);
    });

    it('adds a sender and shows the number as the server normalized it', async () => {
      const calls = fakeApi({
        'GET /api/app/settings': () => settings(),
        'PUT /api/app/settings/smsSenders': () => ({ value: [{ phone: '+15550100001', name: 'Alex' }] }),
      });
      render(<Settings />);

      await screen.findByRole('button', { name: 'Add sender' });
      click('Add sender');
      type('Phone 1', '555-010-0001');
      type('Name 1', 'Alex');
      click('Save texters');

      await screen.findByText('Texters saved.');
      expect(sent(calls, 'PUT', '/api/app/settings/smsSenders').map((c) => c.body)).toEqual([
        { value: [{ phone: '555-010-0001', name: 'Alex' }] },
      ]);
      expect(screen.getByLabelText('Phone 1')).toHaveProperty('value', '+15550100001');
    });

    it('removes a sender and saves the list without it', async () => {
      const calls = fakeApi({
        'GET /api/app/settings': () => settings({
          smsSenders: [{ phone: '+15550100001', name: 'Alex' }, { phone: '+15550100002', name: 'Sam' }],
        }),
        'PUT /api/app/settings/smsSenders': (call) => call.body as object,
      });
      render(<Settings />);

      await screen.findByLabelText('Phone 2');
      click('Remove sender 1');
      click('Save texters');

      await screen.findByText('Texters saved.');
      expect(sent(calls, 'PUT', '/api/app/settings/smsSenders').map((c) => c.body)).toEqual([
        { value: [{ phone: '+15550100002', name: 'Sam' }] },
      ]);
      expect(screen.queryByLabelText('Phone 2')).toBeNull();
    });

    it('names the row the person sees when the server refuses a sender, without the setting path', async () => {
      fakeApi({
        'GET /api/app/settings': () => settings({
          smsSenders: [{ phone: '', name: '' }, { phone: '+15550100001', name: 'Alex' }, { phone: '+15550100002', name: 'Sam' }],
        }),
        'PUT /api/app/settings/smsSenders': () => failure('smsSenders[1].phone must be a phone number in E.164 form', 400),
      });
      render(<Settings />);

      await screen.findByLabelText('Phone 3');
      click('Save texters');

      // The blank first row is not sent, so the Worker says index 1; the person's row is 3.
      expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Phone 3 must be a phone number in E.164 form');
    });

    it('asks for the missing half of a row before it saves anything', async () => {
      const calls = fakeApi({
        'GET /api/app/settings': () => settings({ smsSenders: [{ phone: '+15550100001', name: 'Alex' }, { phone: '', name: '' }] }),
      });
      render(<Settings />);

      await screen.findByLabelText('Phone 2');
      type('Phone 2', '+15550100002');
      click('Save texters');

      expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Name 2 is needed.');
      expect(sent(calls, 'PUT', '/api/app/settings/smsSenders')).toEqual([]);
    });

    it('shows the server\'s message when it refuses the number', async () => {
      fakeApi({
        'GET /api/app/settings': () => settings(),
        'PUT /api/app/settings/smsNumber': () => failure('smsNumber must be a phone number', 400),
      });
      render(<Settings />);

      await screen.findByLabelText('Number notes are texted to');
      type('Number notes are texted to', 'nope');
      click('Save number');

      expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'SmsNumber must be a phone number');
    });
  });

  it('starts a sync', async () => {
    const calls = fakeApi({
      'GET /api/app/settings': () => settings(),
      'POST /api/app/sync': () => json({ started: true }, 202),
    });
    render(<Settings />);

    await screen.findByLabelText('Latitude');
    click('Sync now');

    expect(await screen.findByText(/Sync started/)).toBeTruthy();
    expect(sent(calls, 'POST', '/api/app/sync')).toHaveLength(1);
  });
});

describe('App', () => {
  it('shows the page its tab names and moves between pages with the tab bar', async () => {
    fakeApi({
      'GET /api/app/devices': () => ({ devices: [] }),
      'GET /api/app/devices/pairing': () => ({ armedUntil: null, pending: [] }),
      'GET /api/app/settings': () => settings(),
    });
    location.hash = '#devices';
    render(<App />);

    expect(await screen.findByRole('heading', { level: 1, name: 'Devices' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Devices' }).getAttribute('aria-current')).toBe('page');

    fireEvent.click(screen.getByRole('link', { name: 'Settings' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Settings' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: 'Devices' }).getAttribute('aria-current')).toBeNull();
  });

  it('opens on Photos, and on Photos for a hash it does not know', async () => {
    fakeApi({ 'GET /api/app/photos': () => ({ photos: [] }), 'GET /api/app/photo-ingest-log': () => ({ entries: [] }) });
    location.hash = '#nonsense';
    render(<App />);

    expect(await screen.findByRole('heading', { level: 1, name: 'Photos' })).toBeTruthy();
  });

  it('keeps the people list in step between the People and Calendars sections', async () => {
    fakeApi({
      'GET /api/app/people': () => ({ people: [person()] }),
      'GET /api/app/calendars': () => ({ calendars: [calendar({ personId: 'a' })] }),
    });
    location.hash = '#people';
    render(<App />);

    expect(await screen.findByRole('heading', { level: 1, name: 'People & calendars' })).toBeTruthy();
    expect(await screen.findByText(/Family/)).toBeTruthy();
    await waitFor(() => expect(screen.getByText(/Google calendar · Alex/)).toBeTruthy());
  });
});
