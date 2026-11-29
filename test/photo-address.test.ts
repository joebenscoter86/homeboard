import { afterEach, describe, expect, it, vi } from 'vitest';
import { domainOf, localPartFromBytes, newPhotoAddress, parseDomain, RANDOM_CHARACTERS } from '../src/email/address';
import { GENERATED_LOCAL_PART, isGeneratedPhotoAddress } from '../src/shared/photoAddress';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the generated email-in address', () => {
  it('is fridge- and 26 base32 characters at the domain', () => {
    for (let i = 0; i < 200; i++) {
      const address = newPhotoAddress('example.com');
      expect(address).toMatch(/^fridge-[a-z2-7]{26}@example\.com$/);
      expect(isGeneratedPhotoAddress(address)).toBe(true);
    }
  });

  it('carries 130 random bits: 26 characters of 5 bits each', () => {
    expect(RANDOM_CHARACTERS).toBe(26);
    expect(RANDOM_CHARACTERS * Math.log2(32)).toBeGreaterThanOrEqual(128);
  });

  it('takes its bits from crypto.getRandomValues, one byte per character', () => {
    const spy = vi.spyOn(crypto, 'getRandomValues');

    newPhotoAddress('example.com');

    expect(spy).toHaveBeenCalledTimes(1);
    const bytes = spy.mock.calls[0]![0] as Uint8Array;
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(bytes.length).toBe(26);
  });

  it('maps each byte to base32 from its low 5 bits, so no character is likelier than another', () => {
    expect(localPartFromBytes(Uint8Array.of(0, 1, 25, 26, 31, 32, 255, 0b1110_0111))).toBe('fridge-abz27a7h');
    // Every one of the 32 characters is reachable, and the 256 byte values cover each exactly 8 times.
    const all = localPartFromBytes(Uint8Array.from({ length: 256 }, (_, i) => i)).slice('fridge-'.length);
    const counts = new Map<string, number>();
    for (const ch of all) counts.set(ch, (counts.get(ch) ?? 0) + 1);
    expect(counts.size).toBe(32);
    expect([...counts.values()].every((n) => n === 8)).toBe(true);
  });

  it('is different every time', () => {
    const seen = new Set(Array.from({ length: 500 }, () => newPhotoAddress('example.com')));
    expect(seen.size).toBe(500);
  });
});

describe('isGeneratedPhotoAddress', () => {
  it.each([
    ['photos@example.com', false],
    ['fridge@example.com', false],
    ['family@example.com', false],
    ['fridge-k3x9q2m7ab@example.com', false], // random-looking, but only 10 characters
    [`fridge-${'a'.repeat(25)}@example.com`, false],
    [`fridge-${'a'.repeat(27)}@example.com`, false],
    [`fridge-${'a'.repeat(25)}1@example.com`, false], // 1 is not base32
    [`photos-${'a'.repeat(26)}@example.com`, false],
    [`fridge-${'a'.repeat(26)}`, false], // no domain
    [`fridge-${'a'.repeat(26)}@example.com`, true],
    [`Fridge-${'A'.repeat(26)}@Example.com`, true], // matched case-insensitively, as the email handler does
  ])('%s is %s', (address, generated) => {
    expect(isGeneratedPhotoAddress(address)).toBe(generated);
    if (generated) expect(GENERATED_LOCAL_PART.test(address.split('@')[0]!.toLowerCase())).toBe(true);
  });
});

describe('parseDomain', () => {
  it.each([
    ['example.com', 'example.com'],
    ['  Mail.Example.COM ', 'mail.example.com'],
    ['example.com.', 'example.com'],
    ['my-home.example.co.uk', 'my-home.example.co.uk'],
    ['xn--bcher-kva.example', 'xn--bcher-kva.example'],
    ['a1.io', 'a1.io'],
  ])('accepts %j as %j', (input, domain) => {
    expect(parseDomain(input)).toBe(domain);
  });

  it.each([
    ['not a string', 7],
    ['null', null],
    ['empty', ''],
    ['one label', 'localhost'],
    ['an address', 'photos@example.com'],
    ['a leading @', '@example.com'],
    ['a space', 'exa mple.com'],
    ['an underscore', 'ex_ample.com'],
    ['a leading hyphen', '-example.com'],
    ['a trailing hyphen', 'example-.com'],
    ['an empty label', 'example..com'],
    ['a numeric top label', 'example.123'],
    ['an IP address', '192.168.1.1'],
    ['a label over 63 characters', `${'a'.repeat(64)}.com`],
    ['too long to leave room for the local part', `${'a'.repeat(60)}.${'b'.repeat(60)}.${'c'.repeat(60)}.${'d'.repeat(40)}.com`],
    ['a URL', 'https://example.com'],
    ['a newline', 'example.com\nbcc.example'],
  ])('refuses %s', (_what, input) => {
    expect(parseDomain(input)).toBeNull();
  });

  it('domainOf reads the domain of a stored address', () => {
    expect(domainOf('photos@Example.com')).toBe('example.com');
    expect(domainOf(`fridge-${'a'.repeat(26)}@mail.example.com`)).toBe('mail.example.com');
    expect(domainOf('photos@localhost')).toBeNull();
  });
});
