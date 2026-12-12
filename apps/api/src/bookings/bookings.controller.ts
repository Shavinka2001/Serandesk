import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { decodeCursor, readLimit } from '../common/cursor.js';
import { optionalIsoDate, requireIsoDate } from '../common/dates.js';
import {
  optionalEnum,
  optionalString,
  requireString,
  requireUuid,
  requireUuidField,
} from '../common/validate.js';
import { BusinessPolicy } from '../policies/business.policy.js';
import { normalizePhone, PHONE_HINT } from '../common/phone.js';
import { BookingsService, CALENDAR_MAX_DAYS, type StayChange } from './bookings.service.js';
import { CancelledStaysService } from './cancelled-stays.service.js';
import { fieldError } from './messages.service.js';
import type { AuthUser } from '../auth/auth.types.js';

/**
 * Where a booking may be recorded as having come from.
 *
 * Written out here rather than taken from the Prisma enum so the accepted
 * values are visible beside the route that accepts them, and so adding a
 * channel is a deliberate edit in two places - the database's own type and
 * this list - rather than something a schema change does silently.
 *
 * Recorded by hand. Nothing in this milestone contacts any of these channels.
 */
const BOOKING_SOURCES = [
  'DIRECT',
  'AIRBNB',
  'BOOKING_COM',
  'AGODA',
  'EXPEDIA',
  'OTHER',
] as const;

/**
 * The bookings of one workspace.
 *
 * Addressed by business rather than by property, like the workspace rooms
 * routes next door, because the pilot villa has exactly one property and the
 * screen knows which business it is in and nothing more.
 *
 * Authorization is the `@Can(BusinessPolicy, ...)` on each route, resolved
 * from PostgreSQL on every request. Owner and Reception may both read and
 * write here - taking a booking is Reception's job - so the two abilities are
 * `viewBookings` and `createBooking`, and the service then proves the room
 * belongs to this business's own villa. The business id in the path is an
 * argument, never a credential.
 */
@Controller('businesses/:businessId/bookings')
export class BookingsController {
  constructor(
    private readonly bookings: BookingsService,
    private readonly cancelledStays: CancelledStaysService,
    private readonly policy: BusinessPolicy,
  ) {}

  /**
   * The cancelled stays, latest cancellation first: `?q=` a guest's name or a
   * channel's confirmation number, `?cursor=` from the page before, and
   * `?limit=` up to 100 (25 unless asked). Owner and Reception: a guest
   * ringing about the stay they cancelled rings the desk.
   */
  @Can(BusinessPolicy, 'viewBookings', (context) => [
    context.switchToHttp().getRequest().params.businessId,
  ])
  @Get('cancelled')
  async cancelled(
    @Param('businessId') businessIdParam: string,
    @Query('q') searchParam?: unknown,
    @Query('cursor') cursorParam?: unknown,
    @Query('limit') limitParam?: unknown,
  ) {
    const businessId = requireUuid(businessIdParam, 'businessId');
    if (searchParam !== undefined && typeof searchParam !== 'string') {
      throw new BadRequestException('q: send one search, as text.');
    }
    const search = (searchParam ?? '').trim();
    if (search.length > 100) {
      throw new BadRequestException('q: keep the search to 100 characters.');
    }
    return this.cancelledStays.list(businessId, {
      search: search || null,
      cursor: decodeCursor(cursorParam),
      limit: readLimit(limitParam, 25, 100),
    });
  }

  /**
   * The stays that have not finished yet, soonest arrival first.
   *
   * `today` and `timezone` come back with them, so the screen measures
   * "upcoming" and "the earliest possible departure" the way the property
   * does rather than the way the browser's clock does.
   */
  @Can(BusinessPolicy, 'viewBookings', (context) => [
    context.switchToHttp().getRequest().params.businessId,
  ])
  @Get()
  async list(@Param('businessId') businessIdParam: string) {
    const businessId = requireUuid(businessIdParam, 'businessId');
    return this.bookings.listUpcoming(businessId);
  }

  /**
   * One day at the front desk: the arrivals and the departures.
   *
   * `date` is optional and defaults to today on the property's own wall
   * calendar, so the overview opens on the right day without the browser
   * being asked what day it is. A `date` that is present but not a date is a
   * 400 rather than a quiet fall back to today: a desk shown one day while it
   * believes it asked for another is worse than being told to try again.
   *
   * `today` comes back beside `date`, which is what lets the screen label the
   * two days it offers - today and tomorrow - in the property's terms, and
   * what corrects a tab left open across midnight in Colombo.
   *
   * Reception reads this on every shift, so the ability is `viewBookings`,
   * the same one the upcoming list uses. A departure is the one thing the
   * upcoming list cannot show: by the morning a guest leaves, their stay is
   * already over.
   */
  @Can(BusinessPolicy, 'viewBookings', (context) => [
    context.switchToHttp().getRequest().params.businessId,
  ])
  @Get('day')
  async day(
    @Param('businessId') businessIdParam: string,
    @Query('date') dateParam?: string,
  ) {
    const businessId = requireUuid(businessIdParam, 'businessId');
    const date = optionalIsoDate(dateParam, 'date');

    return this.bookings.listDay(businessId, date);
  }

  /**
   * The room timeline: every room, and the stays in a stretch of days.
   *
   * `from` is the first day shown and defaults to today on the property's
   * own calendar. `days` is how many, 14 unless asked, and at most two
   * months, so one read can never ask the database for a year of stays.
   * Either one present but wrong is a 400 with a sentence, not a quiet
   * default: a desk shown a fortnight it did not ask for is worse than being
   * told to try again.
   */
  @Can(BusinessPolicy, 'viewBookings', (context) => [
    context.switchToHttp().getRequest().params.businessId,
  ])
  @Get('calendar')
  async calendar(
    @Param('businessId') businessIdParam: string,
    @Query('from') fromParam?: string,
    @Query('days') daysParam?: string,
  ) {
    const businessId = requireUuid(businessIdParam, 'businessId');
    const from = optionalIsoDate(fromParam, 'from');
    const days = calendarDays(daysParam);

    return this.bookings.calendar(businessId, from, days);
  }

  /**
   * The rooms free for the whole of a stay.
   *
   * Both dates are required and both are plain calendar dates: there is no
   * default, because guessing the dates somebody meant to type is how a
   * guest ends up in the wrong week. A stay of less than one night is a 400
   * with a sentence; a stay nothing is free for is a 200 carrying the dates
   * and an empty list, which is an answer and not a failure.
   */
  @Can(BusinessPolicy, 'viewBookings', (context) => [
    context.switchToHttp().getRequest().params.businessId,
  ])
  @Get('availability')
  async availability(
    @Param('businessId') businessIdParam: string,
    @Query('arrival') arrivalParam: string,
    @Query('departure') departureParam: string,
    @Query('excludeBooking') excludeParam?: string,
  ) {
    const businessId = requireUuid(businessIdParam, 'businessId');
    const arrival = requireIsoDate(arrivalParam, 'arrival');
    const departure = requireIsoDate(departureParam, 'departure');
    // A stay being moved asks which rooms are free leaving itself out.
    const exclude =
      excludeParam === undefined || excludeParam === ''
        ? null
        : requireUuid(excludeParam, 'excludeBooking');

    return this.bookings.availability(businessId, arrival, departure, exclude);
  }

  /**
   * Takes one booking.
   *
   * `requestKey` is the client's own id for this submission, and it is what
   * makes the call safe to repeat: a retry after a lost response answers with
   * the booking the first attempt made, marked `duplicate`, instead of
   * booking the room twice. A client that sends a fresh key for a retry is
   * asking for a second booking and will get one, so the key belongs to the
   * submission and not to the keystroke.
   *
   * `source` says where the booking came from and defaults to `DIRECT`, so a
   * client that does not send it records a booking taken at the desk - which
   * is what every booking written before this field existed was.
   * `channelReference` is the channel's own confirmation number: optional,
   * and refused on a direct booking, which has no channel to confirm it.
   *
   * The reply is 201 in both cases, with `duplicate` saying which happened.
   * A retry did not create anything, but it is answering the same request the
   * client is still waiting on, and the booking it carries is the one that
   * was made - so the screen has the reservation to show either way.
   */
  @Can(BusinessPolicy, 'createBooking', (context) => [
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
    const input = {
      roomId: requireUuidField(body, 'roomId'),
      guestName: requireString(body, 'guestName', { min: 1, max: 80 }),
      arrival: requireIsoDate(
        (body as Record<string, unknown> | null)?.arrival,
        'arrival',
      ),
      departure: requireIsoDate(
        (body as Record<string, unknown> | null)?.departure,
        'departure',
      ),
      source: optionalEnum(body, 'source', BOOKING_SOURCES, 'DIRECT'),
      channelReference: optionalString(body, 'channelReference', { max: 60 }),
      guestPhone: optionalPhone((body as Record<string, unknown> | null)?.guestPhone),
      requestKey: requireUuidField(body, 'requestKey'),
    };
    const mayRecordPast = await this.policy.recordPastStays(actor, businessId);

    return this.bookings.create(actor, businessId, input, { mayRecordPast });
  }

  /**
   * Changes a stay: any of `roomId`, `arrival`, `departure`, `guestName`.
   *
   * Owner and Reception may both. What is left out stays as it is; sending
   * what the stay already is answers `changed: false`. A clash with another
   * stay or a room block, a checked-in guest's arrival, a final bill, a
   * channel's stay and a checked-out stay are each a 409 with a sentence.
   * `billNeedsReview` says the nights changed under a room charge that was
   * entered for the old stay.
   */
  @Can(BusinessPolicy, 'changeBooking', (context) => [
    context.switchToHttp().getRequest().params.businessId,
  ])
  @Patch(':bookingId')
  async change(
    @Param('businessId') businessIdParam: string,
    @Param('bookingId') bookingIdParam: string,
    @Body() body: unknown,
    @CurrentUser() actor: AuthUser,
  ) {
    const businessId = requireUuid(businessIdParam, 'businessId');
    const bookingId = requireUuid(bookingIdParam, 'bookingId');
    const fields = (body ?? {}) as Record<string, unknown>;
    const has = (field: string) => fields[field] !== undefined && fields[field] !== null;

    const change: StayChange = {};
    if (has('roomId')) change.roomId = requireUuidField(body, 'roomId');
    if (has('arrival')) change.arrival = requireIsoDate(fields.arrival, 'arrival');
    if (has('departure')) change.departure = requireIsoDate(fields.departure, 'departure');
    if (has('guestName')) {
      change.guestName = requireString(body, 'guestName', { min: 1, max: 80 });
    }
    if (Object.keys(change).length === 0) {
      throw new BadRequestException(
        'body: send at least one of roomId, arrival, departure, guestName',
      );
    }

    return this.bookings.change(actor, businessId, bookingId, change);
  }

  /**
   * Cancels one booking, which frees its nights for somebody else.
   *
   * Owner and Reception may both do it. The booking is kept, marked
   * CANCELLED, and drops off the upcoming list and the front desk. Repeating
   * the call is safe: an already cancelled booking answers 200 with
   * `alreadyCancelled: true`. A stay that has already ended is a 409, except
   * for the Owner when nobody checked the guest in: a past stay recorded by
   * mistake, or a guest who never came.
   */
  @Can(BusinessPolicy, 'cancelBooking', (context) => [
    context.switchToHttp().getRequest().params.businessId,
  ])
  @Post(':bookingId/cancel')
  @HttpCode(200)
  async cancel(
    @Param('businessId') businessIdParam: string,
    @Param('bookingId') bookingIdParam: string,
    @CurrentUser() actor: AuthUser,
  ) {
    const businessId = requireUuid(businessIdParam, 'businessId');
    const bookingId = requireUuid(bookingIdParam, 'bookingId');

    const mayRecordPast = await this.policy.recordPastStays(actor, businessId);

    return this.bookings.cancel(actor, businessId, bookingId, { mayRecordPast });
  }
}

/**
 * The guest's WhatsApp number, if one was given, in international form.
 * Blank is "not given"; anything that cannot be a number is a 400 naming
 * the field, so the form shows it beside the input.
 */
function optionalPhone(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string' && value.trim() === '') return null;

  const phone = typeof value === 'string' ? normalizePhone(value) : null;
  if (!phone) throw fieldError('guestPhone', PHONE_HINT);
  return phone;
}

/**
 * How many days the calendar reads: a whole number from 1 to two months.
 * Absent or blank means a fortnight, what fits a laptop screen.
 */
function calendarDays(value: unknown): number {
  if (value === undefined || value === null) return 14;
  if (typeof value === 'string' && value.trim() === '') return 14;

  // `?days=7&days=30` arrives as an array: refused, not guessed between.
  const trimmed = typeof value === 'string' ? value.trim() : '';
  const days = /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN;

  if (!Number.isSafeInteger(days) || days < 1 || days > CALENDAR_MAX_DAYS) {
    throw new BadRequestException(
      `days: must be a whole number from 1 to ${CALENDAR_MAX_DAYS}`,
    );
  }

  return days;
}
