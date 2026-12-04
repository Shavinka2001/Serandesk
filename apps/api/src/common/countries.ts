/**
 * ISO 3166-1 alpha-2 country codes, for a guest's nationality.
 *
 * Derived from the ICU data Node ships with rather than a list kept by hand:
 * every two-letter code that names a region is a country or territory, except
 * the few groupings below that nobody holds a passport of. The browser builds
 * its list the same way, so the two agree on everything a person can pick.
 */

/** Codes ICU names that are groupings or placeholders, not nationalities. */
const NOT_A_NATIONALITY = new Set(['EU', 'EZ', 'UN', 'QO', 'XA', 'XB', 'ZZ']);

function build(): ReadonlySet<string> {
  const names = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
  const codes = new Set<string>();

  for (let first = 65; first <= 90; first += 1) {
    for (let second = 65; second <= 90; second += 1) {
      const code = String.fromCharCode(first, second);
      if (NOT_A_NATIONALITY.has(code)) continue;

      try {
        if (names.of(code)) codes.add(code);
      } catch {
        // Not a region code ICU recognises.
      }
    }
  }

  return codes;
}

export const COUNTRY_CODES: ReadonlySet<string> = build();

export function isCountryCode(value: string): boolean {
  return COUNTRY_CODES.has(value);
}
