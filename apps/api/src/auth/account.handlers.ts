import { Injectable } from '@nestjs/common';
import {
  AuthenticationRegistry,
  EmailVerificationHandler,
  PasswordResetHandler,
  type EmailVerificationLink,
  type PasswordResetAccount,
  type PasswordResetLink,
} from '@nestjs/authentication';
import { MailService } from '../mail/mail.service.js';
import { UsersService } from './users.service.js';

/**
 * Delivers verification links and records verified addresses.
 *
 * The authentication package mints and stores the tokens; this class only
 * sends the link and performs the conditional update on the users table.
 */
@Injectable()
export class SeranDeskEmailVerificationHandler extends EmailVerificationHandler {
  constructor(
    private readonly users: UsersService,
    private readonly mail: MailService,
    registry: AuthenticationRegistry,
  ) {
    super();
    registry.registerHandler('emailVerification', this);
  }

  async send(link: EmailVerificationLink): Promise<void> {
    await this.mail.send({
      to: link.email,
      subject: 'Confirm your email address for SeranDesk',
      actionUrl: link.url,
      text: [
        'Welcome to SeranDesk.',
        '',
        'Confirm your email address to continue:',
        link.url,
        '',
        `This link works once and expires at ${link.expiresAt.toISOString()}.`,
        'If you did not create an account, you can ignore this message.',
      ].join('\n'),
    });
  }

  markVerified(userId: string, email: string): Promise<boolean> {
    return this.users.markVerified(userId, email);
  }
}

/**
 * Finds accounts by address, delivers reset links and stores new password
 * hashes. `hashPassword` is left unimplemented on purpose so that
 * `PasswordHasher` stays the single place passwords are hashed.
 */
@Injectable()
export class SeranDeskPasswordResetHandler extends PasswordResetHandler {
  constructor(
    private readonly users: UsersService,
    private readonly mail: MailService,
    registry: AuthenticationRegistry,
  ) {
    super();
    registry.registerHandler('passwordReset', this);
  }

  findUser(email: string): Promise<PasswordResetAccount | null> {
    return this.users.findCredentials(email);
  }

  async send(link: PasswordResetLink): Promise<void> {
    await this.mail.send({
      to: link.email,
      subject: 'Reset your SeranDesk password',
      actionUrl: link.url,
      text: [
        'Someone asked to reset the password for this SeranDesk account.',
        '',
        'Choose a new password:',
        link.url,
        '',
        `This link works once and expires at ${link.expiresAt.toISOString()}.`,
        'If this was not you, nothing has changed and you can ignore this message.',
      ].join('\n'),
    });
  }

  updatePassword(userId: string, passwordHash: string): Promise<void> {
    return this.users.updatePassword(userId, passwordHash);
  }
}
