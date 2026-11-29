// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, messageOf } from '../../web/app/api';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let fetchMock: ReturnType<typeof vi.fn>;
let reload: ReturnType<typeof vi.fn>;

beforeEach(() => {
  sessionStorage.clear();
  fetchMock = vi.fn();
  reload = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('location', { reload });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('api', () => {
  it('sends same-origin credentials, keeps nothing in the cache and does not follow redirects, so an Access login page is noticed', async () => {
    fetchMock.mockResolvedValue(json({ people: [] }));

    expect(await api.get('/api/app/people')).toEqual({ people: [] });

    expect(fetchMock).toHaveBeenCalledWith('/api/app/people', expect.objectContaining({
      method: 'GET', credentials: 'same-origin', redirect: 'manual', cache: 'no-store',
    }));
  });

  // The Worker reads a body only when it is sent as application/json (src/routes/input.ts).
  it.each([
    ['POST', () => api.post('/api/app/notes', { text: 'Hi' })],
    ['PUT', () => api.put('/api/app/notes', { text: 'Hi' })],
    ['PATCH', () => api.patch('/api/app/notes', { text: 'Hi' })],
  ])('sends an object as JSON, saying so in the content type (%s)', async (method, call) => {
    fetchMock.mockResolvedValue(json({ note: {} }, 201));

    await call();

    const [, init] = fetchMock.mock.calls[0]!;
    expect(init.method).toBe(method);
    expect(init.headers).toEqual({ 'content-type': 'application/json' });
    expect(init.body).toBe('{"text":"Hi"}');
  });

  it('sends FormData as it is, leaving the content type (and its boundary) to the browser', async () => {
    fetchMock.mockResolvedValue(json({ added: 1, rejected: [] }, 201));
    const form = new FormData();
    form.append('file', new Blob(['x'], { type: 'image/jpeg' }), 'a.jpg');

    await api.post('/api/app/photos', form);

    const [, init] = fetchMock.mock.calls[0]!;
    expect(init.body).toBe(form);
    expect(init.headers).toBeUndefined();
  });

  it('takes 204 as success with nothing to read', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));

    expect(await api.del('/api/app/notes/n1')).toBeUndefined();
    expect(fetchMock.mock.calls[0]![1].method).toBe('DELETE');
  });

  it('surfaces the { error } message of a failed call', async () => {
    fetchMock.mockResolvedValue(json({ error: 'another events calendar is already writable' }, 409));

    const failure = await api.put('/api/app/calendars/c1', {}).catch((err: unknown) => err);

    expect(failure).toBeInstanceOf(ApiError);
    expect(failure).toMatchObject({ message: 'another events calendar is already writable', status: 409 });
  });

  it('falls back to the status when the failure carries no message', async () => {
    fetchMock.mockResolvedValue(new Response('<html>oops</html>', { status: 502 }));

    await expect(api.get('/api/app/photos')).rejects.toMatchObject({ message: 'Request failed (502).', status: 502 });
  });

  it('says the server could not be reached when fetch itself fails', async () => {
    fetchMock.mockRejectedValue(new TypeError('Load failed'));

    await expect(api.get('/api/app/photos')).rejects.toMatchObject({ status: 0, message: expect.stringMatching(/reach/i) });
  });

  describe('when Access has ended the session', () => {
    it('reloads the page on a 401 so Access can sign in again', async () => {
      fetchMock.mockResolvedValue(json({ error: 'unauthenticated' }, 401));

      await expect(api.get('/api/app/photos')).rejects.toMatchObject({ status: 401 });

      expect(reload).toHaveBeenCalledOnce();
    });

    it('reloads on a redirect to the Access login page too (a cross-origin redirect arrives opaque)', async () => {
      fetchMock.mockResolvedValue({ type: 'opaqueredirect', status: 0, ok: false });

      await expect(api.get('/api/app/photos')).rejects.toMatchObject({ status: 401 });

      expect(reload).toHaveBeenCalledOnce();
    });

    it('does not reload in a loop if the 401 comes back straight after a reload', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      fetchMock.mockImplementation(async () => json({ error: 'unauthenticated' }, 401));

      await api.get('/api/app/photos').catch(() => {});
      vi.advanceTimersByTime(3_000);
      await api.get('/api/app/photos').catch(() => {});
      expect(reload).toHaveBeenCalledOnce();

      vi.advanceTimersByTime(30_000);
      await api.get('/api/app/photos').catch(() => {});
      expect(reload).toHaveBeenCalledTimes(2);
    });
  });
});

describe('messageOf', () => {
  it('capitalizes the message of an error and has a fallback for anything else', () => {
    expect(messageOf(new ApiError('unknown or expired code', 404))).toBe('Unknown or expired code');
    expect(messageOf(new Error('This picture could not be read.'))).toBe('This picture could not be read.');
    expect(messageOf('boom')).toBe('Something went wrong.');
  });
});
