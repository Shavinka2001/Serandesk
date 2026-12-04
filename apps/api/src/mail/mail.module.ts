import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  InMemoryMailTransport,
  MailModule as NestMailModule,
  SmtpTransport,
} from '@nestjs/mail';
import { BrevoTransport } from './brevo.transport.js';
import { MailService } from './mail.service.js';

/**
 * Outbound email.
 *
 * `MAIL_TRANSPORT=brevo` delivers through Brevo's HTTPS API with
 * `BREVO_API_KEY` and `MAIL_FROM`. Production uses it: Render's free plan
 * blocks the SMTP ports, and HTTPS is always open.
 *
 * `MAIL_TRANSPORT=smtp` delivers through an SMTP server - Gmail with an App
 * Password, Brevo, or any other - configured by `SMTP_HOST`, `SMTP_PORT`,
 * `SMTP_USER`, `SMTP_PASS` and `MAIL_FROM`. Separate variables rather than
 * one URL, because an App Password has spaces and a password in a URL has to
 * be percent-encoded by hand, which is exactly the mistake made at 2am.
 *
 * Any other value keeps mail local (see MailService). The Nest mailer is
 * still given a transport then, an in-memory one that is never called.
 */
@Global()
@Module({
  imports: [
    NestMailModule.forRootAsync({
      isGlobal: false,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const kind = config.get<string>('MAIL_TRANSPORT');
        if (kind !== 'smtp' && kind !== 'brevo') {
          return { transport: new InMemoryMailTransport() };
        }

        const required = (name: string): string => {
          const value = config.get<string>(name)?.trim();
          if (!value) throw new Error(`MAIL_TRANSPORT=${kind} needs ${name}.`);
          return value;
        };

        // A person is waiting on the screen for most of these: two quick
        // attempts, not a minute of backoff.
        const retry = { attempts: 2 };

        if (kind === 'brevo') {
          return {
            transport: new BrevoTransport({ apiKey: required('BREVO_API_KEY') }),
            from: required('MAIL_FROM'),
            retry,
          };
        }

        const port = Number(config.get<string>('SMTP_PORT') ?? '465');

        return {
          transport: new SmtpTransport({
            host: required('SMTP_HOST'),
            port,
            // 465 is TLS from the first byte; 587 upgrades with STARTTLS,
            // which the transport requires by default.
            secure: port === 465,
            auth: { user: required('SMTP_USER'), pass: required('SMTP_PASS') },
          }),
          from: required('MAIL_FROM'),
          retry,
        };
      },
    }),
  ],
  providers: [MailService],
  exports: [MailService],
})
export class MailModule {}
