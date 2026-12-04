import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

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
 * Outbound email.
 *
 * NOTHING IS DELIVERED TO A REAL MAILBOX in either transport below. Both are
 * development aids, and both are chosen by `MAIL_TRANSPORT`:
 *
 *   preview  writes each message to apps/api/.mail-preview/ and logs its link.
 *            Readable through the dev-only endpoint GET /api/dev/mail.
 *   memory   keeps messages in process only, for integration tests.
 *
 * Real delivery needs an SMTP or API credential and a provider transport
 * (@nestjs/mail ships SMTP, Resend, Postmark, SendGrid and SES). That is
 * deliberately not wired up here: it would need secrets this milestone does
 * not have, and a local inbox is what makes the flows testable offline.
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private readonly transport: string;
  private readonly previewDir: string;
  /** Newest first. Bounded so a long-running dev server cannot grow forever. */
  private readonly messages: MailMessage[] = [];
  private static readonly MAX_KEPT = 100;

  constructor(private readonly config: ConfigService) {
    this.transport = this.config.get<string>('MAIL_TRANSPORT') ?? 'preview';
    this.previewDir = resolve(process.cwd(), '.mail-preview');
  }

  /** True when mail is captured locally rather than delivered. Always true today. */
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
