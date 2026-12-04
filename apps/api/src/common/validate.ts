import { BadRequestException } from '@nestjs/common';

/**
 * Small hand-rolled validators.
 *
 * Deliberately not a schema library: the API surface in this milestone is a
 * handful of short bodies, and these keep the rules (and their error messages)
 * next to the behaviour they protect. Swap in a Standard Schema library when
 * the surface grows.
 */

function fail(field: string, message: string): never {
  throw new BadRequestException(`${field}: ${message}`);
}

export function requireString(
  body: unknown,
  field: string,
  { min = 1, max = 200 }: { min?: number; max?: number } = {},
): string {
  const value = (body as Record<string, unknown> | null | undefined)?.[field];
  if (typeof value !== 'string') fail(field, 'is required');
  const trimmed = (value as string).trim();
  if (trimmed.length < min) fail(field, `must be at least ${min} characters`);
  if (trimmed.length > max) fail(field, `must be at most ${max} characters`);
  return trimmed;
}

/**
 * Shape check only. The real proof that an address exists and belongs to the
 * person is the verification link, so this stays permissive rather than
 * rejecting unusual but legal addresses.
 */
export function requireEmail(body: unknown, field = 'email'): string {
  const value = requireString(body, field, { max: 254 });
  if (!/^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(value)) fail(field, 'must be a valid email address');
  return value.normalize('NFC').toLowerCase();
}

/**
 * Length is the rule that matters most, and the only one enforced here.
 * `PasswordHasher` caps the upper end at 4 KiB; 12 is a deliberate floor
 * rather than a composition rule, which pushes people towards passphrases.
 */
export function requirePassword(body: unknown, field = 'password'): string {
  const value = (body as Record<string, unknown> | null | undefined)?.[field];
  if (typeof value !== 'string') fail(field, 'is required');
  if (value.length < 12) fail(field, 'must be at least 12 characters');
  if (value.length > 4096) fail(field, 'must be at most 4096 characters');
  return value;
}

export function requireEnum<const T extends readonly string[]>(
  body: unknown,
  field: string,
  allowed: T,
): T[number] {
  const value = requireString(body, field, { max: 40 });
  if (!allowed.includes(value)) fail(field, `must be one of: ${allowed.join(', ')}`);
  return value as T[number];
}

/**
 * A UUID in a request body, named by its field.
 *
 * The same rule as a path parameter, said against the field it came from, so
 * a malformed id is reported where the caller can see which one it was.
 */
export function requireUuidField(body: unknown, field: string): string {
  return requireUuid(
    (body as Record<string, unknown> | null | undefined)?.[field],
    field,
  );
}

/**
 * A string that may be left out, as a trimmed value or nothing at all.
 *
 * Absent, null and a value of only spaces all come back as `null`, so a field
 * nobody filled in has exactly one representation by the time it reaches the
 * database. A value that is present and too long is still an error.
 */
export function optionalString(
  body: unknown,
  field: string,
  { max = 200 }: { max?: number } = {},
): string | null {
  const value = (body as Record<string, unknown> | null | undefined)?.[field];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') fail(field, 'must be text');

  const trimmed = value.trim();
  if (trimmed === '') return null;
  if (trimmed.length > max) fail(field, `must be at most ${max} characters`);

  return trimmed;
}

/**
 * One of a fixed set, or a stated default when the field is left out.
 *
 * A value that is present is held to the set: an unknown one is refused
 * rather than quietly replaced by the default, because a client that sends
 * "AIRBNB " or "airbnb" should be told so and not have the booking recorded
 * as something else.
 */
export function optionalEnum<const T extends readonly string[]>(
  body: unknown,
  field: string,
  allowed: T,
  fallback: T[number],
): T[number] {
  const value = (body as Record<string, unknown> | null | undefined)?.[field];
  if (value === undefined || value === null || value === '') return fallback;

  return requireEnum(body, field, allowed);
}

/** A UUID path parameter. Rejects anything else before it reaches a query. */
export function requireUuid(value: unknown, field = 'id'): string {
  if (typeof value !== 'string') fail(field, 'is required');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    fail(field, 'must be a valid id');
  }
  return value;
}
