import {
  Body,
  Controller,
  Delete,
  HttpCode,
  Param,
  Post,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { requireIsoDate } from '../common/dates.js';
import {
  optionalString,
  requireEnum,
  requireUuid,
  requireUuidField,
} from '../common/validate.js';
import { BusinessPolicy } from '../policies/business.policy.js';
import { RoomBlocksService } from './room-blocks.service.js';
import type { AuthUser } from '../auth/auth.types.js';

/** Why a room may be taken off sale. */
const BLOCK_REASONS = ['MAINTENANCE', 'OWNER_USE', 'OTHER'] as const;

/**
 * Nights a room is taken off sale without a guest.
 *
 * Read through the calendar (`GET …/bookings/calendar` carries them), written
 * here. Owner and Reception may both block and free a room: it is the desk
 * that knows the shower is broken.
 */
@Controller('businesses/:businessId/room-blocks')
export class RoomBlocksController {
  constructor(private readonly blocks: RoomBlocksService) {}

  /**
   * Blocks nights of one room: `{ roomId, start, end, reason, note?,
   * requestKey }`. `end` is the first night free again, like a departure.
   * A repeat of the same `requestKey` answers with the block it made.
   */
  @Can(BusinessPolicy, 'blockRooms', (context) => [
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
    const fields = body as Record<string, unknown> | null;

    return this.blocks.create(actor, businessId, {
      roomId: requireUuidField(body, 'roomId'),
      start: requireIsoDate(fields?.start, 'start'),
      end: requireIsoDate(fields?.end, 'end'),
      reason: requireEnum(body, 'reason', BLOCK_REASONS),
      note: optionalString(body, 'note', { max: 120 }),
      requestKey: requireUuidField(body, 'requestKey'),
    });
  }

  /**
   * Puts the room back on sale. A block still to come is deleted; one under
   * way is ended today, keeping the nights already past on record.
   */
  @Can(BusinessPolicy, 'blockRooms', (context) => [
    context.switchToHttp().getRequest().params.businessId,
  ])
  @Delete(':blockId')
  @HttpCode(200)
  async remove(
    @Param('businessId') businessIdParam: string,
    @Param('blockId') blockIdParam: string,
    @CurrentUser() actor: AuthUser,
  ) {
    const businessId = requireUuid(businessIdParam, 'businessId');
    const blockId = requireUuid(blockIdParam, 'blockId');

    return this.blocks.remove(actor, businessId, blockId);
  }
}
