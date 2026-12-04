import {
  MailProviderError,
  MailTransport,
  type MailAddress,
  type MailMessage,
  type MailTransportResult,
  type MailTransportSendOptions,
} from '@nestjs/mail';

export type BrevoTransportOptions = {
  apiKey: string;
  /** Per request, in ms. A person is usually waiting on the screen. */
  timeout?: number;
  /** For tests. */
  fetch?: typeof fetch;
};

const ENDPOINT = 'https://api.brevo.com/v3/smtp/email';

/**
 * Brevo's transactional email API (`POST /v3/smtp/email`), over HTTPS.
 *
 * Why not SMTP: Render's free plan blocks outbound traffic to the SMTP ports
 * (25, 465 and 587), so Gmail SMTP never connects from there. Port 443 is
 * open. Brevo's free plan sends 300 emails a day from a verified sender
 * address, with no domain of your own needed.
 */
export class BrevoTransport extends MailTransport {
  readonly #apiKey: string;
  readonly #timeout: number;
  readonly #fetch: typeof fetch;

  constructor(options: BrevoTransportOptions) {
    super();
    if (!options.apiKey) throw new TypeError('BrevoTransport `apiKey` is required');
    this.#apiKey = options.apiKey;
    this.#timeout = options.timeout ?? 15_000;
    this.#fetch = options.fetch ?? fetch;
  }

  async send(
    message: MailMessage,
    { signal, idempotencyKey }: MailTransportSendOptions,
  ): Promise<MailTransportResult> {
    const body = {
      sender: toBrevo(message.from),
      to: message.to.map(toBrevo),
      ...(message.cc.length && { cc: message.cc.map(toBrevo) }),
      ...(message.bcc.length && { bcc: message.bcc.map(toBrevo) }),
      ...(message.replyTo[0] && { replyTo: toBrevo(message.replyTo[0]) }),
      subject: message.subject,
      ...(message.html !== undefined && { htmlContent: message.html }),
      ...(message.text !== undefined && { textContent: message.text }),
      ...(Object.keys(message.headers).length && { headers: message.headers }),
      ...(message.attachments.length && {
        attachment: message.attachments.map((a) => ({
          name: a.filename ?? a.cid ?? 'attachment',
          content: a.content.toString('base64'),
        })),
      }),
    };

    let response: Response;
    try {
      response = await this.#fetch(ENDPOINT, {
        method: 'POST',
        headers: {
          'api-key': this.#apiKey,
          accept: 'application/json',
          'content-type': 'application/json',
          ...(idempotencyKey !== undefined && { 'idempotency-key': idempotencyKey }),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.any([signal, AbortSignal.timeout(this.#timeout)]),
      });
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      // A network failure or a timeout: worth one more try. The API key is
      // never part of the message.
      throw new Error(
        `Brevo could not be reached: ${error instanceof Error ? error.message : 'unknown error'}`,
        { cause: error },
      );
    }

    const parsed: unknown = await response.json().catch(() => undefined);

    if (!response.ok) {
      throw new MailProviderError({
        provider: 'brevo',
        status: response.status,
        providerCode: field(parsed, 'code'),
        detail: field(parsed, 'message'),
      });
    }

    return {
      accepted: message.envelope.to,
      providerMessageId: field(parsed, 'messageId'),
    };
  }
}

function toBrevo({ name, address }: MailAddress): { email: string; name?: string } {
  return name ? { email: address, name } : { email: address };
}

function field(body: unknown, name: string): string | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const value = (body as Record<string, unknown>)[name];
  return typeof value === 'string' ? value : undefined;
}
