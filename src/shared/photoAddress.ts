// The shape of the email-in address, which the Worker generates (email/address.ts) and the phone page
// checks a stored address against, to flag one that was typed in rather than generated. No Workers
// or DOM APIs.

/** The generated local part: `fridge-` and 26 base32 characters, 130 random bits. */
export const GENERATED_LOCAL_PART = /^fridge-[a-z2-7]{26}$/;

/**
 * Whether `address` has a generated local part, in any case (addresses are matched
 * case-insensitively). A typed one, such as photos@, is guessable: the phone page calls it weak.
 */
export function isGeneratedPhotoAddress(address: string): boolean {
  const at = address.lastIndexOf('@');
  return at > 0 && GENERATED_LOCAL_PART.test(address.slice(0, at).toLowerCase());
}
