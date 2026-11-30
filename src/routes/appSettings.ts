// The settings the phone page edits (behind Access). The rules for each key live in db/settings.ts;
// this mostly carries a value to `setSetting` and its refusal back. The email-in address is the
// exception: the Worker makes it (POST /photo-address), and the generic PUT does not take one.
import { Hono } from 'hono';
import { DEFAULT_SETTINGS, getSettings, setSetting, SettingsValidationError, tidyLocation } from '../db/settings';
import { domainOf, newPhotoAddress, parseDomain } from '../email/address';
import type { AppEnv } from '../env';
import { normalizePhone } from '../shared/phone';
import { NOT_AN_OBJECT, readObject } from './input';

/**
 * Senders are matched in lowercase, so the list is saved trimmed and lowercased, without blank
 * entries. Anything that is not a list of strings is returned as it is, for `setSetting` to refuse.
 */
function tidySenders(value: unknown): unknown {
  if (!Array.isArray(value) || value.some((sender) => typeof sender !== 'string')) return value;
  return (value as string[]).map((sender) => sender.trim().toLowerCase()).filter((sender) => sender !== '');
}

/**
 * Texting senders are saved with the phone as E.164 and the name trimmed. A sender whose phone does
 * not normalize, or anything that is not a list of senders, is left as it is, for `setSetting` to refuse.
 */
function tidySmsSenders(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return value.map((sender) => {
    if (typeof sender !== 'object' || sender === null || Array.isArray(sender)) return sender;
    const { phone, name } = sender as Record<string, unknown>;
    return {
      ...sender,
      phone: typeof phone === 'string' ? (normalizePhone(phone) ?? phone) : phone,
      name: typeof name === 'string' ? name.trim() : name,
    };
  });
}

/** The texting number as E.164, or as it is (for `setSetting` to refuse) when it is not a number. */
function tidySmsNumber(value: unknown): unknown {
  return typeof value === 'string' ? (normalizePhone(value) ?? value) : value;
}

export const appSettingsRoutes = new Hono<AppEnv>();

/** Every setting, as `getSettings` reads them: each stored key over its default. */
appSettingsRoutes.get('/', async (c) => c.json(await getSettings(c.env.DB)));

/**
 * `{ value }` in: the whole value for the key, in the shape of its default (see `GET`). 200
 * `{ value }` out, the value as saved (`photoSenders` comes back tidied, and `location` rounded to 2 decimals). 400 with the message of
 * `setSetting`'s refusal for a value of the wrong shape, and with a fixed message for an unknown key,
 * for `filmingUntil` or `pairingArmedUntil`, which their own routes set, and for a `photoAddress`
 * other than null (POST /photo-address makes one; null turns email-in off).
 */
appSettingsRoutes.put('/:key', async (c) => {
  const key = c.req.param('key');
  // Checked here as well as in setSetting, whose message for this quotes the key, and the key is the caller's text.
  if (!Object.hasOwn(DEFAULT_SETTINGS, key)) return c.json({ error: 'unknown setting' }, 400);
  // Only the Filming switch sets it, always 4 hours ahead: a far-off value here would keep Filming on
  // for good, and since its start is read as that value less 4 hours, hide every note meanwhile.
  if (key === 'filmingUntil') return c.json({ error: 'filmingUntil is set by POST /api/app/filming' }, 400);
  // Only "Pair a frame" opens the window, always 10 minutes ahead, and approving a code closes it.
  if (key === 'pairingArmedUntil') return c.json({ error: 'pairingArmedUntil is set by POST /api/app/devices/arm' }, 400);
  const body = await readObject(c);
  if (!body) return c.json({ error: NOT_AN_OBJECT }, 400);
  if (!Object.hasOwn(body, 'value')) return c.json({ error: 'send the new value as { "value": ... }' }, 400);
  // A typed address could be guessable, and it is what keeps strangers' mail off the fridge, so only
  // the generator below sets one. An address stored before this rule keeps working until replaced.
  if (key === 'photoAddress' && body.value !== null) {
    return c.json({ error: 'photoAddress is made by POST /api/app/settings/photo-address' }, 400);
  }

  const value =
    key === 'photoSenders' ? tidySenders(body.value)
    : key === 'location' ? tidyLocation(body.value)
    : key === 'smsSenders' ? tidySmsSenders(body.value)
    : key === 'smsNumber' ? tidySmsNumber(body.value)
    : body.value;
  try {
    await setSetting(c.env.DB, key, value);
  } catch (err) {
    if (err instanceof SettingsValidationError) return c.json({ error: err.message }, 400);
    throw err;
  }
  return c.json({ value });
});

/**
 * Makes a new secret address for email-in (see email/address.ts), saves it as `photoAddress` and
 * answers `{ photoAddress }`. The domain is the body's `domain`, or, when that is left out or blank,
 * the current address's. The old address stops working at once. 400 for a domain that is not a domain
 * name, or for none at all when no address is set yet.
 */
appSettingsRoutes.post('/photo-address', async (c) => {
  const body = await readObject(c);
  if (!body) return c.json({ error: NOT_AN_OBJECT }, 400);
  const typed = body.domain;
  let domain: string | null;
  if (typed === undefined || typed === null || (typeof typed === 'string' && typed.trim() === '')) {
    const { photoAddress } = await getSettings(c.env.DB);
    domain = photoAddress === null ? null : domainOf(photoAddress);
    if (domain === null) return c.json({ error: 'domain is required: the domain Email Routing receives mail for, such as example.com' }, 400);
  } else {
    domain = parseDomain(typed);
    if (domain === null) return c.json({ error: 'domain must be a domain name, such as example.com' }, 400);
  }
  const photoAddress = newPhotoAddress(domain);
  await setSetting(c.env.DB, 'photoAddress', photoAddress);
  return c.json({ photoAddress });
});
