import { Body, Controller, Delete, Get, HttpCode, Param, Post } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { requireEnum, requireUuid } from '../common/validate.js';
import { BusinessPolicy } from '../policies/business.policy.js';
import { CHANNELS, ChannelsService, type Channel } from './channels.service.js';
import { requireFeedUrl } from './feed-fetch.js';
import type { AuthUser } from '../auth/auth.types.js';

/**
 * A room's channel calendars: the address to give the channels, and the
 * addresses taken from them.
 *
 * Owner only, through `manageChannels`. The export address is a secret - it
 * is the only thing standing between a room's calendar and anybody who has
 * it - so Reception neither sees it nor changes what the room listens to.
 * The service proves the room belongs to this business; the business id in
 * the path is an argument, never a credential.
 */
@Controller('businesses/:businessId/rooms/:roomId/channels')
export class ChannelsController {
  constructor(private readonly channels: ChannelsService) {}

  /** The room's export address and its imported calendars. */
  @Can(BusinessPolicy, 'manageChannels', (context) => [
    context.switchToHttp().getRequest().params.businessId,
  ])
  @Get()
  async list(
    @Param('businessId') businessIdParam: string,
    @Param('roomId') roomIdParam: string,
  ) {
    return this.channels.listForRoom(
      requireUuid(businessIdParam, 'businessId'),
      requireUuid(roomIdParam, 'roomId'),
    );
  }

  /**
   * Adds a channel's calendar to the room and reads it at once.
   *
   * `channel` is one of the booking sources other than DIRECT; `url` is the
   * channel's iCal export address. The answer is 201 with the feed even when
   * that first read failed: the feed is kept, and `lastError` says why.
   */
  @Can(BusinessPolicy, 'manageChannels', (context) => [
    context.switchToHttp().getRequest().params.businessId,
  ])
  @Post()
  @HttpCode(201)
  async add(
    @Param('businessId') businessIdParam: string,
    @Param('roomId') roomIdParam: string,
    @Body() body: unknown,
    @CurrentUser() actor: AuthUser,
  ) {
    const businessId = requireUuid(businessIdParam, 'businessId');
    const roomId = requireUuid(roomIdParam, 'roomId');
    const channel = requireEnum(body, 'channel', CHANNELS) as Channel;
    const url = requireFeedUrl(body);

    return this.channels.addFeed(actor, businessId, roomId, { channel, url });
  }

  /** Reads one calendar now, rather than waiting for the timer. */
  @Can(BusinessPolicy, 'manageChannels', (context) => [
    context.switchToHttp().getRequest().params.businessId,
  ])
  @Post(':feedId/sync')
  @HttpCode(200)
  async sync(
    @Param('businessId') businessIdParam: string,
    @Param('roomId') roomIdParam: string,
    @Param('feedId') feedIdParam: string,
  ) {
    return this.channels.syncNow(
      requireUuid(businessIdParam, 'businessId'),
      requireUuid(roomIdParam, 'roomId'),
      requireUuid(feedIdParam, 'feedId'),
    );
  }

  /**
   * Stops listening to a calendar. Its stays still to come are cancelled
   * here, since nothing would update them again; the count comes back.
   */
  @Can(BusinessPolicy, 'manageChannels', (context) => [
    context.switchToHttp().getRequest().params.businessId,
  ])
  @Delete(':feedId')
  @HttpCode(200)
  async remove(
    @Param('businessId') businessIdParam: string,
    @Param('roomId') roomIdParam: string,
    @Param('feedId') feedIdParam: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.channels.removeFeed(
      actor,
      requireUuid(businessIdParam, 'businessId'),
      requireUuid(roomIdParam, 'roomId'),
      requireUuid(feedIdParam, 'feedId'),
    );
  }
}
