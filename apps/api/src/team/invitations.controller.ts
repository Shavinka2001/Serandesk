import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { CurrentUser, Public } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { requireString } from '../common/validate.js';
import { InvitationsService } from './invitations.service.js';
import type { AuthUser } from '../auth/auth.types.js';

/**
 * The invited person's side of an invitation.
 *
 * Not nested under a business: the token identifies the business, and a
 * recipient has no membership yet, so no business-scoped policy could pass.
 */
@Controller('invitations')
export class InvitationsController {
  constructor(private readonly invitations: InvitationsService) {}

  /**
   * Describes an invitation so the page can explain itself before anyone signs
   * in. Public, and deliberately thin: the business name, the invited address
   * and the role, or a reason the link cannot be used. Reading never consumes
   * the token.
   */
  @Public()
  @Get('preview')
  preview(@Query('token') token: string) {
    return this.invitations.preview(requireString({ token }, 'token', { max: 500 }));
  }

  /**
   * Accepts the invitation for the signed-in account. Requires a session, so
   * the recipient registers or signs in first; the service then checks that
   * the account holds the invited address and that the address is verified.
   */
  @Can.Anyone()
  @Post('accept')
  @HttpCode(200)
  async accept(@Body() body: unknown, @CurrentUser() user: AuthUser) {
    const token = requireString(body, 'token', { max: 500 });
    return this.invitations.accept(user, token);
  }
}
