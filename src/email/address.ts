// The secret address photos are emailed to. Mail is accepted only when it is delivered to this
// address and comes from an allowed sender (email/ingest.ts), and a sender can be forged where the
// sender's domain does not enforce DMARC, so the address is what keeps strangers' pictures off the
// fridge. It works like a password, so the Worker makes it from random bits and nobody types it in:
// `fridge-` and 26 base32 characters, 130 bits from `crypto.getRandomValues` (the shape is
// GENERATED_LOCAL_PART in shared/photoAddress.ts).

/** RFC 4648 base32 in lowercase. There are 32, so `byte & 31` is unbiased. */
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
/** 26 characters of 5 bits each: 130 bits. */
export const RANDOM_CHARACTERS = 26;
const PREFIX = 'fridge-';
/** An address may be 254 characters (settings.ts), and the local part takes 33 of them and the `@` one. */
const MAX_DOMAIN_LENGTH = 254 - PREFIX.length - RANDOM_CHARACTERS - 1;

/** The local part for these random bytes: one base32 character per byte, from its low 5 bits. */
export const localPartFromBytes = (bytes: Uint8Array): string =>
  PREFIX + Array.from(bytes, (b) => BASE32[b & 31]).join('');

/** A new secret address at `domain` (already checked by `parseDomain`). */
export const newPhotoAddress = (domain: string): string =>
  `${localPartFromBytes(crypto.getRandomValues(new Uint8Array(RANDOM_CHARACTERS)))}@${domain}`;

/** One DNS label: letters, digits and inner hyphens, 1 to 63 characters. */
const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
/** The last label: letters only, or an IDN in its `xn--` form. */
const TOP_LABEL = /^([a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;

/**
 * `value` as a domain name, trimmed and lowercased with no trailing dot (`Example.com.` is
 * `example.com`), or null for anything else: not a string, one label, a label with other characters
 * (an `@`, a space, an underscore), or too long to leave room for the local part.
 */
export function parseDomain(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const domain = value.trim().toLowerCase().replace(/\.$/, '');
  if (domain.length > MAX_DOMAIN_LENGTH) return null;
  const labels = domain.split('.');
  if (labels.length < 2 || !labels.every((label) => LABEL.test(label)) || !TOP_LABEL.test(labels.at(-1)!)) return null;
  return domain;
}

/** The domain part of a stored address, if it is one `parseDomain` accepts. */
export const domainOf = (address: string): string | null => parseDomain(address.slice(address.lastIndexOf('@') + 1));
