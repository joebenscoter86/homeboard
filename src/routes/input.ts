// Reading and checking the JSON a phone request carries. Shared by the routes that take a body;
// each route says what its own fields must be.
import type { Context } from 'hono';
import type { AppEnv } from '../env';

export type JsonObject = Record<string, unknown>;

/** The 400 message for a body that is not a JSON object. It does not quote the body. */
export const NOT_AN_OBJECT = 'the body must be a JSON object, sent as application/json';

/** Whether the request says its body is JSON: `application/json`, with or without parameters such as a charset. */
const sentAsJson = (c: Context<AppEnv>): boolean =>
  (c.req.header('Content-Type') ?? '').split(';')[0]!.trim().toLowerCase() === 'application/json';

/**
 * The request body parsed as JSON, or undefined if it does not parse or is not sent as
 * `application/json`. The type is required, never guessed: a page on another site can send a
 * text/plain or form body without the browser asking first, but not a JSON one. (The Origin check
 * in auth/sameOrigin.ts is what refuses such a request; this is a second wall.)
 */
export async function readJson(c: Context<AppEnv>): Promise<unknown> {
  if (!sentAsJson(c)) return undefined;
  return c.req.json().catch(() => undefined);
}

/** The request body if it is a JSON object (see `readJson`). Null for anything else: bad JSON, an array, a string, a number or null. */
export async function readObject(c: Context<AppEnv>): Promise<JsonObject | null> {
  const body = await readJson(c);
  return typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as JsonObject) : null;
}

/** The message for the first of `fields` that `body` leaves out, or null if it has them all. */
export function missingField(body: JsonObject, fields: readonly string[]): string | null {
  const field = fields.find((name) => body[name] === undefined);
  return field === undefined ? null : `${field} is required`;
}

/** `value` trimmed, if it is a string of `min` to `max` characters once trimmed (an emoji counts as one); otherwise null. */
export function trimmedText(value: unknown, min: number, max: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  // A character is at most two UTF-16 units, so a longer text is too long without being counted.
  if (text.length > max * 2) return null;
  const length = [...text].length;
  return length >= min && length <= max ? text : null;
}
