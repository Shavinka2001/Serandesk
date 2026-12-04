import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Mailer } from '@nestjs/mail';

export type MailMessage = {
  to: string;
  subject: string;
  /** Plain text body. Links appear here in full so they can be copied. */
  text: string;
  /** The action link, kept separate so the dev inbox can show it on its own. */
  actionUrl?: string;
  sentAt: Date;
};

/**
 * Outbound email, chosen by `MAIL_TRANSPORT`:
 *
 *   brevo    DELIVERS to the real mailbox through Brevo's HTTPS API. What
 *            production uses (Render's free plan blocks SMTP ports).
 *   smtp     DELIVERS to the real mailbox, through the SMTP server configured
 *            in MailModule.
 *   preview  writes each message to apps/api/.mail-preview/ and logs its link.
 *            Readable through the dev-only endpoint GET /api/dev/mail.
 *            Nothing is delivered. The default, for local development.
 *   memory   keeps messages in process only, for integration tests.
 *
 * The last 100 messages are kept in memory whatever the transport, for the
 * tests; their links are logged only by `preview`, because in production a
 * link in the log is a working token for somebody else's account.
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private readonly transport: string;
  private readonly previewDir: string;
  /** Newest first. Bounded so a long-running dev server cannot grow forever. */
  private readonly messages: MailMessage[] = [];
  private static readonly MAX_KEPT = 100;

  constructor(
    private readonly config: ConfigService,
    private readonly mailer: Mailer,
  ) {
    this.transport = this.config.get<string>('MAIL_TRANSPORT') ?? 'preview';
    this.previewDir = resolve(process.cwd(), '.mail-preview');

    if (this.config.get<string>('NODE_ENV') === 'production' && !this.delivers) {
      this.logger.warn(
        `MAIL_TRANSPORT is "${this.transport}" in production: no email will reach anyone, ` +
          'so nobody can confirm an address or accept an invitation. Set MAIL_TRANSPORT=brevo.',
      );
    }
  }

  /** True when mail goes to a real mailbox. */
  private get delivers(): boolean {
    return this.transport === 'smtp' || this.transport === 'brevo';
  }

  /** True when mail is captured locally rather than delivered. */
  get isLocalOnly(): boolean {
    return this.transport === 'preview' || this.transport === 'memory';
  }

  async send(message: Omit<MailMessage, 'sentAt'>): Promise<void> {
    const stored: MailMessage = { ...message, sentAt: new Date() };

    this.messages.unshift(stored);
    if (this.messages.length > MailService.MAX_KEPT) {
      this.messages.length = MailService.MAX_KEPT;
    }

    if (this.transport === 'memory') return;

    if (this.delivers) {
      // Kept in memory only, never on disk. A failure is thrown to the
      // caller: an invitation that did not go must not be reported as sent.
      try {
        await this.mailer.send({ to: stored.to, subject: stored.subject, text: stored.text });
        this.logger.log(`Mail sent: "${stored.subject}"`);
      } catch (error) {
        this.logger.error(
          `Mail delivery (${this.transport}) failed: ${error instanceof Error ? error.message : 'unknown error'}`,
        );
        throw error;
      }
      return;
    }

    // The link is logged because that is how a developer completes the flow
    // locally. It is a single-use token for an address the developer controls
    // in development; no password, session value or invite token for a real
    // account is ever logged.
    this.logger.log(`[local mail] to=${stored.to} subject="${stored.subject}"`);
    if (stored.actionUrl) this.logger.log(`[local mail] link: ${stored.actionUrl}`);

    try {
      await mkdir(this.previewDir, { recursive: true });
      const name = `${stored.sentAt.toISOString().replace(/[:.]/g, '-')}-${this.slug(stored.to)}.txt`;
      const body = [
        `To: ${stored.to}`,
        `Subject: ${stored.subject}`,
        `Date: ${stored.sentAt.toISOString()}`,
        '',
        stored.text,
      ].join('\n');
      await writeFile(resolve(this.previewDir, name), body, 'utf8');
    } catch (error) {
      // A failed preview write must not fail the request that triggered it.
      this.logger.warn(
        `Could not write the mail preview file: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
  }

  /** Newest first. Used by the dev-only inbox endpoint and by integration tests. */
  list(): MailMessage[] {
    return [...this.messages];
  }

  /** The most recent message sent to an address, for integration tests. */
  lastTo(email: string): MailMessage | undefined {
    const wanted = email.trim().toLowerCase();
    return this.messages.find((message) => message.to.toLowerCase() === wanted);
  }

  clear(): void {
    this.messages.length = 0;
  }

  private slug(value: string): string {
    return value.replace(/[^a-z0-9]+/gi, '-').toLowerCase().slice(0, 40);
  }
}
