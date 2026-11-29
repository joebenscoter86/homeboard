// Photos: pick pictures, shrink them in the browser and upload them one at a time; then hide, mark as
// demo or delete them, and read the email ingest log.
import { useState } from 'preact/hooks';
import { api, messageOf } from '../api';
import { formatBytes } from '../format';
import { resizeToJpeg } from '../resize';
import type { IngestEntry, Photo, UploadResult } from '../types';
import { ErrorLine, Section, useAction, useLoad } from '../ui';

type Step = 'waiting' | 'resizing' | 'uploading' | 'added' | 'refused' | 'failed';

interface Upload {
  name: string;
  step: Step;
  /** The reason, for a file that was refused or failed. */
  detail?: string;
}

const STEP_TEXT: Record<Step, string> = {
  waiting: 'Waiting', resizing: 'Resizing…', uploading: 'Uploading…', added: 'Added', refused: 'Not added', failed: 'Failed',
};

/** The name the server sees: the picture is a JPEG now whatever it was before (IMG_1.HEIC becomes IMG_1.jpg). */
const jpegName = (name: string): string => `${name.replace(/\.[^./\\]*$/, '') || 'photo'}.jpg`;

const plural = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;

function Uploader({ onUploaded }: { onUploaded(): void }) {
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [busy, setBusy] = useState(false);

  const update = (index: number, change: Partial<Upload>) =>
    setUploads((list) => list.map((upload, i) => (i === index ? { ...upload, ...change } : upload)));

  /**
   * One file per request, one request at a time. The Worker buffers a whole request and a phone
   * should hold one decoded picture at a time, so a long selection costs time, not memory.
   */
  async function uploadAll(files: File[]) {
    setBusy(true);
    setUploads(files.map((file) => ({ name: file.name, step: 'waiting' })));
    for (const [index, file] of files.entries()) {
      try {
        update(index, { step: 'resizing' });
        const jpeg = await resizeToJpeg(file);
        update(index, { step: 'uploading' });
        const form = new FormData();
        form.append('file', jpeg, jpegName(file.name));
        const result = await api.post<UploadResult>('/api/app/photos', form);
        // The Worker answers 201 even for a file it refuses: `rejected` says why.
        if (result.added > 0 && result.rejected.length === 0) update(index, { step: 'added' });
        else update(index, { step: 'refused', detail: result.rejected.map((r) => r.reason).join(', ') || 'not added' });
      } catch (err) {
        update(index, { step: 'failed', detail: messageOf(err) });
      }
    }
    setBusy(false);
    onUploaded();
  }

  function onPick(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = ''; // so picking the same pictures again counts as a change
    if (files.length > 0) void uploadAll(files);
  }

  const finished = uploads.filter((u) => u.step === 'added' || u.step === 'refused' || u.step === 'failed').length;
  const added = uploads.filter((u) => u.step === 'added').length;

  return (
    <Section title="Add photos" hint="Pictures are shrunk to fit the frame before they are sent, so a phone photo is a few hundred KB.">
      <label class={`btn primary${busy ? ' disabled' : ''}`}>
        Add photos
        <input class="visually-hidden" type="file" accept="image/*" multiple disabled={busy} onChange={onPick} />
      </label>
      {busy && <progress class="progress" max={uploads.length} value={finished} aria-label="Upload progress" />}
      {uploads.length > 0 && (
        <ul class="uploads">
          {uploads.map((upload, i) => (
            <li key={i}>
              <span class="name">{upload.name}</span>
              <span class={`state ${upload.step}`}>{upload.detail ? `${STEP_TEXT[upload.step]}: ${upload.detail}` : STEP_TEXT[upload.step]}</span>
            </li>
          ))}
        </ul>
      )}
      {!busy && uploads.length > 0 && (
        <p role="status">
          {plural(added, 'photo')} added{uploads.length > added ? `, ${uploads.length - added} not added` : ''}.
        </p>
      )}
    </Section>
  );
}

function PhotoCard({ photo, onChanged, onDeleted }: { photo: Photo; onChanged(photo: Photo): void; onDeleted(id: string): void }) {
  const { busy, error, run } = useAction();
  const isDemo = photo.source === 'demo';

  const change = (changes: { hidden?: boolean; demo?: boolean }) =>
    run(async () => onChanged((await api.patch<{ photo: Photo }>(`/api/app/photos/${photo.id}`, changes)).photo));

  function remove() {
    if (!confirm('Delete this photo for good?')) return;
    void run(async () => {
      await api.del(`/api/app/photos/${photo.id}`);
      onDeleted(photo.id);
    });
  }

  return (
    <li class={`photo${photo.hidden ? ' is-hidden' : ''}`}>
      <div class="thumb">
        <img src={`/api/app/photos/${photo.id}/file`} alt="Photo" loading="lazy" decoding="async" />
        <span class="badges">
          {photo.hidden && <span class="badge">Hidden</span>}
          {isDemo && <span class="badge demo">Demo</span>}
          {photo.source === 'email' && <span class="badge">Email</span>}
        </span>
      </div>
      <p class="meta">
        <span>{photo.width}×{photo.height}</span>
        <span>{formatBytes(photo.bytes)}</span>
        <span>{new Date(photo.addedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span>
      </p>
      {photo.sender && <p class="meta">from {photo.sender}</p>}
      <div class="actions">
        <button type="button" class="btn small" disabled={busy} onClick={() => change({ hidden: !photo.hidden })}>
          {photo.hidden ? 'Show' : 'Hide'}
        </button>
        <button
          type="button"
          class="btn small"
          disabled={busy || photo.source === 'email'}
          title={photo.source === 'email' ? 'A photo that came by email cannot be a demo photo' : undefined}
          onClick={() => change({ demo: !isDemo })}
        >
          {isDemo ? 'Not demo' : 'Mark as demo'}
        </button>
        <button type="button" class="btn small danger" disabled={busy} onClick={remove}>Delete</button>
      </div>
      <ErrorLine message={error} />
    </li>
  );
}

function IngestLog() {
  const { data: entries, error } = useLoad(async () => (await api.get<{ entries: IngestEntry[] }>('/api/app/photo-ingest-log')).entries);
  return (
    <details class="log">
      <summary>Email log ({entries?.length ?? '…'})</summary>
      <ErrorLine message={error} />
      {entries?.length === 0 && <p class="hint">No photos have been emailed yet.</p>}
      <ul>
        {entries?.map((entry) => (
          <li key={entry.id}>
            <p>
              <strong>{entry.outcome}</strong>
              {entry.detail ? `: ${entry.detail}` : ''}
            </p>
            <p class="meta">
              <span>{new Date(entry.at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span>
              {entry.sender && <span>{entry.sender}</span>}
            </p>
          </li>
        ))}
      </ul>
    </details>
  );
}

export function Photos() {
  const { data: photos, error, reload, setData } = useLoad(async () => (await api.get<{ photos: Photo[] }>('/api/app/photos')).photos);

  return (
    <>
      <Uploader onUploaded={reload} />
      <Section title={`Library${photos ? ` (${photos.length})` : ''}`} hint="Demo photos are the only ones the fridge shows in Filming mode.">
        <ErrorLine message={error} />
        {photos?.length === 0 && <p class="empty">No photos yet.</p>}
        <ul class="photo-grid">
          {photos?.map((photo) => (
            <PhotoCard
              key={photo.id}
              photo={photo}
              onChanged={(next) => setData((list) => list?.map((p) => (p.id === next.id ? next : p)))}
              onDeleted={(id) => setData((list) => list?.filter((p) => p.id !== id))}
            />
          ))}
        </ul>
      </Section>
      <IngestLog />
    </>
  );
}
