import { Controller, Get, Param } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { requireUuid } from '../common/validate.js';
import { BusinessPolicy } from '../policies/business.policy.js';
import { PropertiesService } from './properties.service.js';

/**
 * Property data is business-specific, so every route requires an active
 * membership in the business named in the path.
 */
@Controller('businesses/:businessId/properties')
export class PropertiesController {
  constructor(private readonly properties: PropertiesService) {}

  @Can(BusinessPolicy, 'view', (context) => [
    context.switchToHttp().getRequest().params.businessId,
  ])
  @Get()
  async list(@Param('businessId') businessIdParam: string) {
    const businessId = requireUuid(businessIdParam, 'businessId');
    return { properties: await this.properties.listForBusiness(businessId) };
  }
}
