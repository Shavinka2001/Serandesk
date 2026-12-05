import {
  BadRequestException,
  Body,
  Controller,
  type ExecutionContext,
  Get,
  HttpCode,
  Param,
  Patch,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { fieldError } from '../common/field-error.js';
import { requireUuid } from '../common/validate.js';
import { BusinessPolicy } from '../policies/business.policy.js';
import {
  HOUSEKEEPING_NOTE_MAX,
  HOUSEKEEPING_STATUSES,
  HousekeepingService,
  type HousekeepingChange,
} from './housekeeping.service.js';
import type { AuthUser } from '../auth/auth.types.js';

const businessIdOf = (context: ExecutionContext): readonly [string] => [
  context.switchToHttp().getRequest<{ params: { businessId: string } }>().params.businessId,
];

type Status = (typeof HOUSEKEEPING_STATUSES)[number];

function statusField(body: Record<string, unknown>, field: string): Status | undefined {
  const value = body[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !HOUSEKEEPING_STATUSES.includes(value as Status)) {
    throw new BadRequestException(
      `${field}: must be one of: ${HOUSEKEEPING_STATUSES.join(', ')}`,
    );
  }
  return value as Status;
}

/**
 * The housekeeping board: every room, whether it is ready, and what today
 * means for it. Every role may read it and move a room along (`tidyRooms`);
 * it names no guests, so Housekeeping learns nothing here that the bookings
 * routes keep from it.
 */
@Controller('businesses/:businessId/housekeeping')
export class HousekeepingController {
  constructor(private readonly housekeeping: HousekeepingService) {}

  @Can(BusinessPolicy, 'tidyRooms', businessIdOf)
  @Get()
  async board(@Param('businessId') businessIdParam: string) {
    return this.housekeeping.board(requireUuid(businessIdParam, 'businessId'));
  }

  /**
   * `{ status?, from?, note? }`: a new status, the one the person saw (a
   * different one now is a 409 naming who changed it), and a note of at
   * most 200 characters, "" or null to clear it. Answers with the board.
   */
  @Can(BusinessPolicy, 'tidyRooms', businessIdOf)
  @Patch('rooms/:roomId')
  @HttpCode(200)
  async change(
    @Param('businessId') businessIdParam: string,
    @Param('roomId') roomIdParam: string,
    @Body() body: unknown,
    @CurrentUser() actor: AuthUser,
  ) {
    const businessId = requireUuid(businessIdParam, 'businessId');
    const roomId = requireUuid(roomIdParam, 'roomId');
    const fields = (body ?? {}) as Record<string, unknown>;
    if (typeof fields !== 'object' || Array.isArray(fields)) {
      throw new BadRequestException('Send the change as an object.');
    }

    const input: HousekeepingChange = {};
    const status = statusField(fields, 'status');
    const from = statusField(fields, 'from');
    if (status !== undefined) input.status = status;
    if (from !== undefined) {
      if (status === undefined) {
        throw new BadRequestException('from: only goes with a status');
      }
      input.from = from;
    }

    if ('note' in fields) {
      const note = fields.note;
      if (note !== null && typeof note !== 'string') {
        throw fieldError('note', 'Write the note as text.');
      }
      const trimmed = note?.trim() ?? '';
      if (trimmed.length > HOUSEKEEPING_NOTE_MAX) {
        throw fieldError(
          'note',
          `Keep the note to ${HOUSEKEEPING_NOTE_MAX} characters; this one is ${trimmed.length}.`,
        );
      }
      input.note = trimmed === '' ? null : trimmed;
    }

    if (input.status === undefined && input.note === undefined) {
      throw new BadRequestException('Send a status, a note, or both.');
    }

    return this.housekeeping.change(actor, businessId, roomId, input);
  }
}
