import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { BusinessStatus } from '@prisma/client';
import { requireEnum, requireUuid } from '../common/validate.js';
import { PlatformPolicy } from '../policies/platform.policy.js';
import { PlatformService } from './platform.service.js';
import type { AuthUser } from '../auth/auth.types.js';

/**
 * Super Admin only. Every route carries the same policy check, which reads the
 * flag from the user row; nothing a client sends can satisfy it.
 */
@Can(PlatformPolicy, 'administer')
@Controller('platform')
export class PlatformController {
  constructor(private readonly platform: PlatformService) {}

  @Get('businesses')
  async listBusinesses() {
    return { businesses: await this.platform.listBusinesses() };
  }

  @Post('businesses/:businessId/status')
  @HttpCode(200)
  async setStatus(
    @Param('businessId') businessIdParam: string,
    @Body() body: unknown,
    @CurrentUser() actor: AuthUser,
  ) {
    const businessId = requireUuid(businessIdParam, 'businessId');
    const status = requireEnum(body, 'status', [
      BusinessStatus.ACTIVE,
      BusinessStatus.SUSPENDED,
    ] as const);

    return this.platform.setStatus(actor, businessId, status as BusinessStatus);
  }
}
