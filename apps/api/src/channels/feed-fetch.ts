import { BadRequestException } from '@nestjs/common';
import { isIP } from 'node:net';
import { looksLikeCalendar } from './ical.js';

/**
 * Reading a channel's calendar from the address an owner pasted.
 *
 * The API fetches that address from its own network, so the address is held
 * to a few rules first. In production it must be HTTPS and must not name this
 * machine or a private network: an owner's form must not be a way to make the
 * server read its own internal services. Development and the tests also accept
 * plain HTTP and local addresses, because that is where their fake channels
 * live.
 *
 * This checks the address as written. It does not resolve the name, so a
 * public hostname that resolves to a private address is not caught here; that
 * belongs to the network the API is deployed in.
 */

const MAX_URL = 2_000;

/** A calendar bigger than this is not a villa's: the read stops. */
const MAX_BYTES = 5 * 1024 * 1024;

const TIMEOUT_MS = 20_000;

/** A sentence for the owner about why the last read failed. */
export class FeedError extends Error {}

function strict(): boolean {
  return process.env.NODE_ENV === 'production';
}

/**
 * The calendar address from a request body, normalised.
 *
 * `webcal://` is what some channels show for "subscribe" and means HTTPS, so
 * it is accepted and rewritten rather than refused.
 */
export function requireFeedUrl(body: unknown, field = 'url'): string {
  const raw = (body as Record<string, unknown> | null | undefined)?.[field];
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new BadRequestException(`${field}: is required`);
  }

  let text = raw.trim();
  if (text.length > MAX_URL) {
    throw new BadRequestException(`${field}: must be at most ${MAX_URL} characters`);
  }

  if (/^webcals?:\/\//i.test(text)) text = text.replace(/^webcals?:\/\//i, 'https://');

  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new BadRequestException(`${field}: must be a web address starting with https://`);
  }

  const allowed = strict() ? ['https:'] : ['https:', 'http:'];
  if (!allowed.includes(url.protocol)) {
    throw new BadRequestException(`${field}: must be a web address starting with https://`);
  }

  // A password in the address would be stored and shown back on screen.
  if (url.username || url.password) {
    throw new BadRequestException(`${field}: must not contain a user name or password`);
  }

  if (strict() && isPrivateHost(url.hostname)) {
    throw new BadRequestException(`${field}: must be a public web address`);
  }

  return url.toString();
}

/**
 * Loopback, private, link-local and unspecified addresses, and names that
 * only mean something inside a network.
 */
function isPrivateHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();

  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (!host.includes('.') && !isIP(host)) return true;

  if (isIP(host) === 4) {
    const [a, b] = host.split('.').map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }

  if (isIP(host) === 6) {
    return (
      host === '::' ||
      host === '::1' ||
      host.startsWith('fc') ||
      host.startsWith('fd') ||
      host.startsWith('fe80') ||
      host.startsWith('::ffff:')
    );
  }

  return false;
}

/**
 * The calendar's text.
 *
 * Every way this can fail ends as a `FeedError` carrying a sentence an owner
 * can act on, which is what is stored as the feed's last error. Nothing from
 * the remote server's own error text is passed through.
 */
export async function fetchCalendar(url: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetch(url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        accept: 'text/calendar, text/plain;q=0.9, */*;q=0.1',
        'user-agent': 'SeranDesk-Calendar-Sync/1.0',
      },
    });
  } catch {
    clearTimeout(timer);
    throw new FeedError(
      controller.signal.aborted
        ? 'The calendar address took too long to answer.'
        : 'The calendar address could not be reached.',
    );
  }

  try {
    if (!response.ok) {
      throw new FeedError(
        response.status === 404 || response.status === 410
          ? 'The calendar address no longer exists. Copy a fresh one from the channel.'
          : `The calendar address answered with an error (${response.status}).`,
      );
    }

    const text = await readCapped(response);

    if (!looksLikeCalendar(text)) {
      throw new FeedError('That address did not return a calendar. Check it is the iCal export link.');
    }

    return text;
  } catch (error) {
    if (error instanceof FeedError) throw error;
    throw new FeedError(
      controller.signal.aborted
        ? 'The calendar address took too long to answer.'
        : 'The calendar could not be read.',
    );
  } finally {
    clearTimeout(timer);
  }
}

async function readCapped(response: Response): Promise<string> {
  if (!response.body) return '';

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;

    total += value.byteLength;
    if (total > MAX_BYTES) {
      await reader.cancel();
      throw new FeedError('The calendar is too large to be a room calendar.');
    }
    chunks.push(value);
  }

  return Buffer.concat(chunks).toString('utf8');
}
