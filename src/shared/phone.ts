// Phone numbers for texting notes to the fridge. Numbers are kept as E.164 (+ and up to 15 digits).

const E164 = /^\+[1-9]\d{7,14}$/;

/**
 * E.164 for a typed number, or null. Spaces, dashes, dots and parentheses are dropped. Ten digits are
 * a US number (+1), eleven starting with 1 get a +, and a leading + is kept as typed.
 */
export function normalizePhone(input: string): string | null {
  const text = input.replace(/[\s\-.()]/g, '');
  let candidate: string;
  if (text.startsWith('+')) candidate = text;
  else if (/^\d{10}$/.test(text)) candidate = `+1${text}`;
  else if (/^1\d{10}$/.test(text)) candidate = `+${text}`;
  else return null;
  return E164.test(candidate) ? candidate : null;
}

/** For logs: the last 2 digits only. */
export const maskPhone = (e164: string): string => `…${e164.slice(-2)}`;

/** True for a string that is already in the E.164 form `normalizePhone` makes. */
export const isE164 = (value: string): boolean => E164.test(value);
