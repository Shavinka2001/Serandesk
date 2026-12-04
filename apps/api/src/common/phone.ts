/**
 * Guest phone numbers, in the one form a WhatsApp link can use.
 *
 * A WhatsApp link (`https://wa.me/94771234567`) needs the full international
 * number: country code, no leading zero, no plus, no spaces. The desk types
 * numbers every way there is - "077 123 4567", "+44 7700 900123",
 * "0044 7700 900123", "94771234567" - so they are brought to E.164
 * ("+94771234567") on the way in and stored that way.
 *
 * A number written the local way (with a leading 0, or short enough to have
 * no country code) is read as the villa's own country's. That is Sri Lanka
 * (+94) for every villa today; a villa abroad would carry its own code.
 *
 * The web app runs the same function, so what the desk is shown before
 * saving is exactly what is saved.
 */

export const DEFAULT_CALLING_CODE = '94';

/** "+94771234567": a plus, a country code that does not start with 0, 7–15 digits in all. */
export const E164 = /^\+[1-9][0-9]{6,14}$/;

export const PHONE_HINT = 'Enter the guest’s mobile number, like +94 77 123 4567 or 077 123 4567.';

/**
 * The number in E.164, or null when it cannot be one.
 *
 * Null for anything with letters in it, too few or too many digits, or a
 * country code starting with 0 - never a guess that would message a stranger.
 */
export function normalizePhone(
  raw: string,
  callingCode: string = DEFAULT_CALLING_CODE,
): string | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;

  // Only the characters people write numbers with.
  if (!/^\+?[0-9 ()\-./]+$/.test(trimmed)) return null;

  let digits = trimmed.replace(/[^0-9]/g, '');
  const international = trimmed.startsWith('+');

  let e164: string;
  if (international) {
    e164 = `+${digits}`;
  } else if (digits.startsWith('00')) {
    // The international prefix dialled from most of the world.
    e164 = `+${digits.slice(2)}`;
  } else if (digits.startsWith('0')) {
    // Local form: the trunk 0 is replaced by the country code.
    digits = digits.replace(/^0+/, '');
    if (digits.length < 6) return null;
    e164 = `+${callingCode}${digits}`;
  } else if (digits.startsWith(callingCode) && digits.length > 10) {
    // "94771234567": the country code typed without its plus.
    e164 = `+${digits}`;
  } else if (digits.length <= 10) {
    // "771234567": a local number without its trunk 0. Too short to be a
    // subscriber number anywhere is refused, not padded with a country.
    if (digits.length < 6) return null;
    e164 = `+${callingCode}${digits}`;
  } else {
    // Long and without a plus: an international number missing its plus.
    e164 = `+${digits}`;
  }

  return E164.test(e164) ? e164 : null;
}
