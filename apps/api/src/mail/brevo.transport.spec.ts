import { MailProviderError, type MailMessage } from '@nestjs/mail';
import { describe, expect, it, vi } from 'vitest';
import { BrevoTransport } from './brevo.transport.js';

const message = {
  from: { name: 'SeranDesk', address: 'desk@example.com' },
  to: [{ address: 'guest@example.com' }],
  cc: [],
  bcc: [],
  replyTo: [],
  subject: 'Confirm your email',
  text: 'Open https://example.com/verify?token=abc',
  headers: {},
  attachments: [],
  envelope: { from: 'desk@example.com', to: ['guest@example.com'] },
} as unknown as MailMessage;

const options = () => ({ signal: new AbortController().signal, attempt: 1 });

describe('BrevoTransport', () => {
  it('posts the message to the Brevo API with the key in a header', async () => {
    const fetch = vi.fn(async () => Response.json({ messageId: '<m1@brevo>' }, { status: 201 }));
    const transport = new BrevoTransport({ apiKey: 'xkeysib-test', fetch });

    const result = await transport.send(message, options());

    expect(result).toEqual({ accepted: ['guest@example.com'], providerMessageId: '<m1@brevo>' });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.brevo.com/v3/smtp/email');
    expect((init.headers as Record<string, string>)['api-key']).toBe('xkeysib-test');
    expect(JSON.parse(init.body as string)).toEqual({
      sender: { email: 'desk@example.com', name: 'SeranDesk' },
      to: [{ email: 'guest@example.com' }],
      subject: 'Confirm your email',
      textContent: 'Open https://example.com/verify?token=abc',
    });
  });

  it('turns a refusal into a permanent provider error', async () => {
    const fetch = vi.fn(async () =>
      Response.json({ code: 'unauthorized', message: 'Key not found' }, { status: 401 }),
    );
    const transport = new BrevoTransport({ apiKey: 'wrong', fetch });

    const error = await transport.send(message, options()).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(MailProviderError);
    expect((error as MailProviderError).permanent).toBe(true);
    expect((error as Error).message).not.toContain('wrong');
  });

  it('reports a network failure without the key', async () => {
    const fetch = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    const transport = new BrevoTransport({ apiKey: 'xkeysib-secret', fetch });

    const error = await transport.send(message, options()).catch((e: unknown) => e);

    expect((error as Error).message).toContain('Brevo could not be reached');
    expect((error as Error).message).not.toContain('xkeysib-secret');
  });

  it('needs a key', () => {
    expect(() => new BrevoTransport({ apiKey: '' })).toThrow(/apiKey/);
  });
});
