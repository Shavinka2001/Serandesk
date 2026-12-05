import { BadRequestException, Controller, type ExecutionContext, Get, Param, Query } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { requireUuid } from '../common/validate.js';
import { BusinessPolicy } from '../policies/business.policy.js';
import { monthBounds } from './report.js';
import { ReportsService } from './reports.service.js';

const businessIdOf = (context: ExecutionContext): readonly [string] => [
  context.switchToHttp().getRequest<{ params: { businessId: string } }>().params.businessId,
];

/**
 * A villa's month in figures: occupancy, revenue, sources, rooms and
 * payments, beside the month before. Owner only (`viewReports`).
 */
@Controller('businesses/:businessId/reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  /** `?month=YYYY-MM`; absent or blank is this month on the villa's calendar. */
  @Can(BusinessPolicy, 'viewReports', businessIdOf)
  @Get()
  async month(@Param('businessId') businessIdParam: string, @Query('month') monthParam: unknown) {
    const businessId = requireUuid(businessIdParam, 'businessId');
    let month: string | null = null;
    if (monthParam !== undefined && monthParam !== '') {
      if (typeof monthParam !== 'string' || !monthBounds(monthParam)) {
        throw new BadRequestException('month: must be a month like 2026-12, between 2000 and 2100.');
      }
      month = monthParam;
    }
    return this.reports.month(businessId, month);
  }
}
