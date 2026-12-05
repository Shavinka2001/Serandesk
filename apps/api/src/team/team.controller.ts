import { Body, Controller, Delete, Get, HttpCode, Param, Post } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { MembershipRole } from '@prisma/client';
import { requireEmail, requireEnum, requireUuid } from '../common/validate.js';
import { BusinessPolicy } from '../policies/business.policy.js';
import { InvitationsService } from './invitations.service.js';
import { TeamService } from './team.service.js';
import type { AuthUser } from '../auth/auth.types.js';

/**
 * Owner-only team management, scoped to one business.
 *
 * Authorization is the `@Can(BusinessPolicy, 'manageTeam', ...)` on each route.
 * The resolver hands the policy the `:businessId` from the path, and the policy
 * loads the membership itself: the id in the URL is an argument, never a
 * credential. The UI hiding a button is not part of this.
 */
@Controller('businesses/:businessId/team')
export class TeamController {
  constructor(
    private readonly team: TeamService,
    private readonly invitations: InvitationsService,
  ) {}

  @Can(BusinessPolicy, 'manageTeam', (context) => [
    context.switchToHttp().getRequest().params.businessId,
  ])
  @Get()
  async list(@Param('businessId') businessIdParam: string) {
    const businessId = requireUuid(businessIdParam, 'businessId');

    return {
      members: await this.team.listMembers(businessId),
      pendingInvitations: await this.invitations.listPending(businessId),
    };
  }

  /**
   * Grants Reception or Housekeeping; never Owner. The roles are listed
   * rather than taken from the enum, so a role added later cannot silently
   * widen what this endpoint accepts. Housekeeping is for a villa: a
   * restaurant has no rooms to clean.
   */
  @Can(BusinessPolicy, 'manageTeam', (context) => [
    context.switchToHttp().getRequest().params.businessId,
  ])
  @Post('invitations')
  @HttpCode(201)
  async invite(
    @Param('businessId') businessIdParam: string,
    @Body() body: unknown,
    @CurrentUser() actor: AuthUser,
  ) {
    const businessId = requireUuid(businessIdParam, 'businessId');
    const email = requireEmail(body);
    const role = requireEnum(body, 'role', [
      MembershipRole.RECEPTION,
      MembershipRole.HOUSEKEEPING,
    ] as const);

    const invitation = await this.invitations.invite(actor, businessId, {
      email,
      role: role as MembershipRole,
    });

    return { invitation };
  }

  @Can(BusinessPolicy, 'manageTeam', (context) => [
    context.switchToHttp().getRequest().params.businessId,
  ])
  @Post('invitations/:invitationId/resend')
  @HttpCode(200)
  async resend(
    @Param('businessId') businessIdParam: string,
    @Param('invitationId') invitationIdParam: string,
    @CurrentUser() actor: AuthUser,
  ) {
    const businessId = requireUuid(businessIdParam, 'businessId');
    const invitationId = requireUuid(invitationIdParam, 'invitationId');

    return { invitation: await this.invitations.resend(actor, businessId, invitationId) };
  }

  @Can(BusinessPolicy, 'manageTeam', (context) => [
    context.switchToHttp().getRequest().params.businessId,
  ])
  @Delete('invitations/:invitationId')
  @HttpCode(204)
  async cancel(
    @Param('businessId') businessIdParam: string,
    @Param('invitationId') invitationIdParam: string,
    @CurrentUser() actor: AuthUser,
  ) {
    const businessId = requireUuid(businessIdParam, 'businessId');
    const invitationId = requireUuid(invitationIdParam, 'invitationId');

    await this.invitations.cancel(actor, businessId, invitationId);
  }

  @Can(BusinessPolicy, 'manageTeam', (context) => [
    context.switchToHttp().getRequest().params.businessId,
  ])
  @Delete('members/:userId')
  @HttpCode(204)
  async remove(
    @Param('businessId') businessIdParam: string,
    @Param('userId') userIdParam: string,
    @CurrentUser() actor: AuthUser,
  ) {
    const businessId = requireUuid(businessIdParam, 'businessId');
    const userId = requireUuid(userIdParam, 'userId');

    await this.team.removeMember(actor, businessId, userId);
  }
}
