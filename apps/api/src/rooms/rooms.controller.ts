import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { requireString, requireUuid } from '../common/validate.js';
import { BusinessPolicy } from '../policies/business.policy.js';
import { RoomsService } from './rooms.service.js';
import type { AuthUser } from '../auth/auth.types.js';

/**
 * The rooms of one property.
 *
 * Authorization is the `@Can(BusinessPolicy, ...)` on each route, enforced on
 * every request: `view` for reading, which Reception has, and `manageRooms`
 * for adding, which only an Owner has. The policy loads the membership from
 * PostgreSQL itself, so the business id in the path is an argument and never a
 * credential, and the service then proves the property belongs to that same
 * business. A navigation item that is hidden is a courtesy, not part of this.
 */
@Controller('businesses/:businessId/properties/:propertyId/rooms')
export class RoomsController {
  constructor(private readonly rooms: RoomsService) {}

  @Can(BusinessPolicy, 'view', (context) => [
    context.switchToHttp().getRequest().params.businessId,
  ])
  @Get()
  async list(
    @Param('businessId') businessIdParam: string,
    @Param('propertyId') propertyIdParam: string,
  ) {
    const businessId = requireUuid(businessIdParam, 'businessId');
    const propertyId = requireUuid(propertyIdParam, 'propertyId');

    return { rooms: await this.rooms.listForProperty(businessId, propertyId) };
  }

  /**
   * One field: the room's name or number, whichever that property uses.
   *
   * `requireString` trims it and holds it to 1-60 characters, so a name of
   * spaces is rejected rather than stored, and what is saved is what the list
   * will show. A name already in use at this property comes back 409.
   */
  @Can(BusinessPolicy, 'manageRooms', (context) => [
    context.switchToHttp().getRequest().params.businessId,
  ])
  @Post()
  @HttpCode(201)
  async create(
    @Param('businessId') businessIdParam: string,
    @Param('propertyId') propertyIdParam: string,
    @Body() body: unknown,
    @CurrentUser() actor: AuthUser,
  ) {
    const businessId = requireUuid(businessIdParam, 'businessId');
    const propertyId = requireUuid(propertyIdParam, 'propertyId');
    const name = requireString(body, 'name', { min: 1, max: 60 });

    return { room: await this.rooms.create(actor, businessId, propertyId, name) };
  }
}
