import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { requireString, requireUuid } from '../common/validate.js';
import { BusinessPolicy } from '../policies/business.policy.js';
import { RoomsService } from './rooms.service.js';
import type { AuthUser } from '../auth/auth.types.js';

/**
 * The rooms of a workspace, for a business with one property.
 *
 * The property-scoped routes next door are the shape a business with several
 * properties needs; this pair is what a screen can call when it knows which
 * business it is in and nothing more. It exists because the pilot workspace
 * has exactly one villa, and because a workspace whose property row was never
 * written must still be able to add its first room.
 *
 * Authorization is the `@Can(BusinessPolicy, ...)` on each route, resolved
 * from the database on every request: `view` for reading, which Reception has,
 * and `manageRooms` for adding, which only an Owner has. The business id in
 * the path is an argument, never a credential.
 */
@Controller('businesses/:businessId/rooms')
export class WorkspaceRoomsController {
  constructor(private readonly rooms: RoomsService) {}

  /**
   * The property and its rooms.
   *
   * Read-only, always: a workspace with no property yet reports
   * `property: null` and an empty list rather than having one written for it.
   * Opening and refreshing a screen must not change anything.
   */
  @Can(BusinessPolicy, 'view', (context) => [
    context.switchToHttp().getRequest().params.businessId,
  ])
  @Get()
  async list(@Param('businessId') businessIdParam: string) {
    const businessId = requireUuid(businessIdParam, 'businessId');
    return this.rooms.listForBusiness(businessId);
  }

  /**
   * Adds a room, and the property to hold it if this workspace has none.
   *
   * One field: the room's name or number, whichever that property uses.
   * `requireString` trims it and holds it to 1-60 characters, so a name of
   * spaces is rejected rather than stored. A name already in use comes back
   * 409, and nothing — property included — is written when it does.
   */
  @Can(BusinessPolicy, 'manageRooms', (context) => [
    context.switchToHttp().getRequest().params.businessId,
  ])
  @Post()
  @HttpCode(201)
  async create(
    @Param('businessId') businessIdParam: string,
    @Body() body: unknown,
    @CurrentUser() actor: AuthUser,
  ) {
    const businessId = requireUuid(businessIdParam, 'businessId');
    const name = requireString(body, 'name', { min: 1, max: 60 });

    return this.rooms.createForBusiness(actor, businessId, name);
  }
}
