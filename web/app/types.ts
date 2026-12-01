// The JSON the phone API sends, as the page reads it. The routes in src/routes/ (appPeople.ts, appCalendars.ts,
// photos.ts, notes.ts, appDevices.ts, appSettings.ts) are the source of truth; keep these in step with them.
import type { Person, SoakSummary } from '@shared/types';

export type { Person, SoakSummary };

export interface Photo {
  id: string;
  source: 'upload' | 'email' | 'demo';
  sender: string | null;
  width: number;
  height: number;
  bytes: number;
  addedAt: string;
  hidden: boolean;
}

/** `POST /api/app/photos` answers 201 even if every file was refused: `rejected` says what became of each. */
export interface UploadResult {
  added: number;
  rejected: { name: string; reason: string }[];
}

export interface IngestEntry {
  id: number;
  at: string;
  source: string;
  sender: string | null;
  outcome: string;
  detail: string | null;
}

export interface FridgeNote {
  id: string;
  text: string;
  author: string;
  createdAt: string;
  expiresAt: string | null;
  /** When someone checked it off, or null while it is still open. */
  doneAt: string | null;
  /** The local part of the Access email that checked it off, or null (the fridge, or no one known). */
  doneBy: string | null;
}

export type CalendarKind = 'google' | 'ics';
export type CalendarRole = 'events' | 'filming';
export type DisplayMode = 'full' | 'busy' | 'hidden';

/** The seven fields a client sets. */
export interface CalendarFields {
  kind: CalendarKind;
  source: string;
  label: string;
  personId: string | null;
  role: CalendarRole;
  writable: boolean;
  displayMode: DisplayMode;
}

export interface Calendar extends CalendarFields {
  id: string;
  lastOkAt: string | null;
  failingSince: string | null;
  lastError: string | null;
}

export interface Device {
  id: string;
  name: string;
  createdAt: string;
  lastSeenAt: string | null;
  appVersion: string | null;
  kioskVersion: string | null;
  revokedAt: string | null;
  /** The newest heartbeat; `socTempC` and `uptimeS` are null when it came from a browser with no kiosk. */
  lastHeartbeat: { at: string; socTempC: number | null; uptimeS: number | null } | null;
}

/** A frame asking to pair, without its code: when it asked, and where from as Cloudflare saw it. */
export interface PendingPairing {
  createdAt: string;
  expiresAt: string;
  /** Two-letter country code. */
  country: string | null;
  /** The network's name, or its AS number. */
  network: string | null;
}

/** `GET /api/app/devices/pairing`: until when frames may start pairing (null when closed), and who is asking. */
export interface PairingState {
  armedUntil: string | null;
  pending: PendingPairing[];
}

/** The settings the page edits. The API sends more (idle, brightness, alertWindow); the page leaves those alone. */
export interface Settings {
  timezone: string;
  location: { lat: number | null; lon: number | null };
  filmingUntil: string | null;
  filmingNames: string[];
  photoSenders: string[];
  /** The secret address photos are emailed to; null while email-in is off. Only POST /photo-address sets one. */
  photoAddress: string | null;
  /** The number notes are texted to (E.164); null while texting is off. */
  smsNumber: string | null;
  /** Who may text a note: E.164 phone and the name the byline shows. */
  smsSenders: { phone: string; name: string }[];
}
