import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  UnauthorizedException,
} from '@nestjs/common';
import {
  Authenticate,
  CurrentUser,
  EmailVerificationService,
  PasswordResetService,
  Public,
  SignInService,
} from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { requireEmail, requirePassword, requireString } from '../common/validate.js';
import { MembershipsService } from '../memberships/memberships.service.js';
import { UsersService } from './users.service.js';
import type { AuthUser } from './auth.types.js';

/**
 * Registration, sign-in, sign-out, email verification and password reset.
 *
 * Sign-in deliberately succeeds for an account whose address is not yet
 * verified: the person needs somewhere to land, and to be able to ask for
 * another link. Verification is enforced where it matters instead, on business
 * creation and on invitation acceptance.
 */
@Controller('auth')
export class AuthController {
  constructor(
    private readonly users: UsersService,
    private readonly memberships: MembershipsService,
    private readonly signInService: SignInService,
    private readonly emailVerification: EmailVerificationService,
    private readonly passwordReset: PasswordResetService,
  ) {}

  @Public()
  @Post('register')
  @HttpCode(201)
  async register(@Body() body: unknown) {
    const email = requireEmail(body);
    const name = requireString(body, 'name', { min: 2, max: 120 });
    const password = requirePassword(body);

    const user = await this.users.register({ email, name, password });
    await this.emailVerification.send({ id: user.id, email: user.email });

    return {
      user: this.publicUser(user),
      // Tells the client to show "check your email" rather than guessing.
      verificationRequired: true,
    };
  }

  @Public()
  @Post('sign-in')
  @HttpCode(200)
  async signIn(@Body() body: unknown) {
    const email = requireEmail(body);
    const password = requireString(body, 'password', { max: 4096 });

    const user = await this.users.verifyCredentials(email, password);
    // One message for both a wrong address and a wrong password, so the
    // response cannot be used to find out which addresses are registered.
    if (!user) throw new UnauthorizedException('Email address or password is incorrect.');

    await this.signInService.signIn(user.id, { method: 'password' });

    return {
      user: this.publicUser(user),
      memberships: await this.memberships.listForUser(user.id),
    };
  }

  @Can.Anyone()
  @Post('sign-out')
  @HttpCode(200)
  async signOut() {
    const endedSession = await this.signInService.signOut();
    return { signedOut: endedSession };
  }

  /** The signed-in account, plus where it may go next. */
  @Can.Anyone()
  @Get('me')
  async me(@CurrentUser() user: AuthUser) {
    return {
      user: this.publicUser(user),
      memberships: await this.memberships.listForUser(user.id),
    };
  }

  /**
   * Completes verification. The page holding the token POSTs it here rather
   * than following a GET, because mail scanners and link previews follow GET
   * links and would burn the single-use token.
   */
  @Public()
  @Post('verify-email')
  @HttpCode(200)
  async verifyEmail(@Body() body: unknown) {
    const token = requireString(body, 'token', { max: 500 });
    const result = await this.emailVerification.verify(token);

    if (!result) {
      throw new BadRequestException(
        'This verification link is no longer valid. Request a new one from your account.',
      );
    }

    return { email: result.email, emailVerified: true };
  }

  /**
   * Requires a session rather than taking an address, so it cannot be used to
   * probe which addresses are registered.
   */
  @Can.Anyone()
  @Post('resend-verification')
  @HttpCode(202)
  async resendVerification(@CurrentUser() user: AuthUser) {
    if (user.emailVerified) return { sent: false, reason: 'already_verified' };
    await this.emailVerification.send({ id: user.id, email: user.email });
    return { sent: true };
  }

  /**
   * Always 202, whether or not the address has an account. The service returns
   * before it looks the account up, so neither the body nor the timing reveals
   * which addresses are registered.
   */
  @Public()
  @Post('forgot-password')
  @HttpCode(202)
  forgotPassword(@Body() body: unknown) {
    const email = requireEmail(body);
    this.passwordReset.request(email);
    return { accepted: true };
  }

  @Public()
  @Post('reset-password')
  @HttpCode(200)
  async resetPassword(@Body() body: unknown) {
    const token = requireString(body, 'token', { max: 500 });
    const password = requirePassword(body);

    // signIn: false keeps the flow explicit - the person signs in with the new
    // password, which also proves it is the one they meant to set.
    const result = await this.passwordReset.reset(token, password, { signIn: false });

    if (!result) {
      throw new BadRequestException(
        'This reset link is no longer valid. Request a new one and try again.',
      );
    }

    return { reset: true };
  }

  /** Never includes the password hash; `AuthUser` does not carry it. */
  private publicUser(user: AuthUser) {
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      emailVerified: user.emailVerified,
      isSuperAdmin: user.isSuperAdmin,
    };
  }
}
