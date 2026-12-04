import { Controller, Get, NotFoundException } from '@nestjs/common';
import { Public } from '@nestjs/authentication';
import { ConfigService } from '@nestjs/config';
import { MailService } from '../mail/mail.service.js';

/**
 * Local inbox for the mail the app would have sent.
 *
 * This exists because nothing is delivered to a real mailbox in development:
 * verification, reset and invitation links are captured locally, and this is
 * how you read them without a mail provider. It is NOT evidence that email
 * delivery works.
 *
 * Disabled when NODE_ENV is production.
 */
@Controller('dev/mail')
export class DevMailController {
  constructor(
    private readonly mail: MailService,
    private readonly config: ConfigService,
  ) {}

  @Public()
  @Get()
  list() {
    if (this.config.get<string>('NODE_ENV') === 'production') {
      throw new NotFoundException();
    }

    return {
      notice:
        'Local development inbox. These messages were never delivered to a real mailbox.',
      transport: this.config.get<string>('MAIL_TRANSPORT') ?? 'preview',
      messages: this.mail.list().map((message) => ({
        to: message.to,
        subject: message.subject,
        actionUrl: message.actionUrl,
        sentAt: message.sentAt,
      })),
    };
  }
}
