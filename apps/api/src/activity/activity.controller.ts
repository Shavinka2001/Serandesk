import { BadRequestException, Controller, type ExecutionContext, Get, Param, Query } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { decodeCursor, readLimit } from '../common/cursor.js';
import { requireUuid } from '../common/validate.js';
import { BusinessPolicy } from '../policies/business.policy.js';
import { ACTIVITY_KINDS, type ActivityKind } from './activity.js';
import { ActivityService } from './activity.service.js';

const businessIdOf = (context: ExecutionContext): readonly [string] => [
  context.switchToHttp().getRequest<{ params: { businessId: string } }>().params.businessId,
];

/** Who did what in the workspace, newest first. Owner only (`viewActivity`). */
@Controller('businesses/:businessId/activity')
export class ActivityController {
  constructor(private readonly activity: ActivityService) {}

  /**
   * `?kind=` one of bookings, money, rooms, team, settings; `?person=` a
   * member's user id; `?cursor=` from the page before; `?limit=` up to 100
   * (50 unless asked).
   */
  @Can(BusinessPolicy, 'viewActivity', businessIdOf)
  @Get()
  async page(
    @Param('businessId') businessIdParam: string,
    @Query('kind') kindParam?: unknown,
    @Query('person') personParam?: unknown,
    @Query('cursor') cursorParam?: unknown,
    @Query('limit') limitParam?: unknown,
  ) {
    const businessId = requireUuid(businessIdParam, 'businessId');
    let kind: ActivityKind | null = null;
    if (kindParam !== undefined && kindParam !== '') {
      if (typeof kindParam !== 'string' || !ACTIVITY_KINDS.includes(kindParam as ActivityKind)) {
        throw new BadRequestException(`kind: must be one of: ${ACTIVITY_KINDS.join(', ')}`);
      }
      kind = kindParam as ActivityKind;
    }
    const person =
      personParam === undefined || personParam === ''
        ? null
        : requireUuid(typeof personParam === 'string' ? personParam : '', 'person');
    return this.activity.page(businessId, {
      kind,
      person,
      cursor: decodeCursor(cursorParam),
      limit: readLimit(limitParam, 50, 100),
    });
  }
}
