import { Module } from '@nestjs/common';
import { MembershipsModule } from '../memberships/memberships.module.js';
import { PoliciesModule } from '../policies/policies.module.js';
import { InvitationsController } from './invitations.controller.js';
import { InvitationsService } from './invitations.service.js';
import { TeamController } from './team.controller.js';
import { TeamService } from './team.service.js';

@Module({
  imports: [MembershipsModule, PoliciesModule],
  controllers: [TeamController, InvitationsController],
  providers: [TeamService, InvitationsService],
  exports: [InvitationsService],
})
export class TeamModule {}
