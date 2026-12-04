import { Controller, Get, Header, NotFoundException, Param } from '@nestjs/common';
import { Public } from '@nestjs/authentication';
import { ChannelsService } from './channels.service.js';

/**
 * A room's calendar, for Airbnb, Booking.com, Agoda and Expedia to read.
 *
 * Public, because the channels fetch it with no session of ours. The 64-hex
 * token in the path is the whole of the access control, and the calendar
 * gives away as little as it can: the nights that are taken, as "Not
 * available", and nothing about who is staying.
 *
 * Two forms of the same address:
 *
 *   /api/ical/<token>.ics          every confirmed stay of the room
 *   /api/ical/<token>/airbnb.ics   the same, less the stays that came from
 *                                  Airbnb's own calendar
 *
 * Anything unknown - a token that is not a room's, a channel that is not one,
 * a suspended business - is the same plain 404, so the addresses cannot be
 * probed.
 */
@Controller('ical')
export class IcalExportController {
  constructor(private readonly channels: ChannelsService) {}

  @Public()
  @Get(':file')
  @Header('content-type', 'text/calendar; charset=utf-8')
  @Header('cache-control', 'no-store')
  async room(@Param('file') file: string) {
    return this.serve(stripIcs(file), null);
  }

  @Public()
  @Get(':token/:file')
  @Header('content-type', 'text/calendar; charset=utf-8')
  @Header('cache-control', 'no-store')
  async roomForChannel(@Param('token') token: string, @Param('file') file: string) {
    const slug = stripIcs(file);
    return this.serve(token, slug === null ? '' : slug);
  }

  private async serve(token: string | null, slug: string | null): Promise<string> {
    const body = token === null ? null : await this.channels.exportCalendar(token, slug);
    if (body === null) throw new NotFoundException('Calendar not found.');
    return body;
  }
}

function stripIcs(file: string): string | null {
  return file.toLowerCase().endsWith('.ics') ? file.slice(0, -4) : null;
}
