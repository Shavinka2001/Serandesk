import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Req,
  StreamableFile,
  type ExecutionContext,
} from '@nestjs/common';
import { Authenticate, CurrentUser, Public } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { BusinessType } from '@prisma/client';
import { requireEnum, requireString, requireUuid } from '../common/validate.js';
import { MembershipsService } from '../memberships/memberships.service.js';
import { BusinessPolicy } from '../policies/business.policy.js';
import { OnboardingPolicy } from '../policies/onboarding.policy.js';
import { BusinessSettingsService } from './business-settings.service.js';
import { BusinessesService } from './businesses.service.js';
import type { AuthUser } from '../auth/auth.types.js';

@Controller('businesses')
export class BusinessesController {
  constructor(
    private readonly businesses: BusinessesService,
    private readonly memberships: MembershipsService,
    private readonly settings: BusinessSettingsService,
  ) {}

  /**
   * Creates the caller's business and their Owner membership.
   *
   * `verifiedEmail: true` is enforced by the authentication guard in addition
   * to the policy, so an unverified account cannot reach the handler even if
   * the policy were ever loosened.
   *
   * Idempotent: a second call from an account that already owns a business
   * returns that same workspace with `created: false`.
   */
  @Authenticate({ verifiedEmail: true })
  @Can(OnboardingPolicy, 'createBusiness')
  @Post()
  @HttpCode(201)
  async create(@Body() body: unknown, @CurrentUser() user: AuthUser) {
    const name = requireString(body, 'name', { min: 2, max: 120 });
    const type = requireEnum(body, 'type', [BusinessType.VILLA, BusinessType.RESTAURANT] as const);

    const { business, created } = await this.businesses.createForOwner(user, {
      name,
      type: type as BusinessType,
    });

    return { business, created };
  }

  /**
   * The workspace a member may enter: the business and the caller's own role.
   * Membership is required; a business id alone gets a 404.
   */
  @Can(BusinessPolicy, 'view', (context) => [
    context.switchToHttp().getRequest().params.businessId,
  ])
  @Get(':businessId')
  async findOne(@Param('businessId') businessIdParam: string, @CurrentUser() user: AuthUser) {
    const businessId = requireUuid(businessIdParam, 'businessId');

    const business = await this.businesses.findById(businessId);
    if (!business) throw new NotFoundException('Business not found.');

    const membership = await this.memberships.requireActive(user.id, businessId);

    return { business, role: membership.role };
  }

  /** Owner. The villa's name, address, phone and email; a field left out is kept. */
  @Can(BusinessPolicy, 'manageSettings', businessIdOf)
  @Patch(':businessId')
  async update(
    @Param('businessId') businessIdParam: string,
    @Body() body: unknown,
    @CurrentUser() user: AuthUser,
  ) {
    const businessId = requireUuid(businessIdParam, 'businessId');
    return { business: await this.settings.update(businessId, user, body) };
  }

  /**
   * Owner. The logo, sent as the image itself (`Content-Type: image/png`,
   * `image/jpeg` or `image/webp`), at most 512 KB.
   */
  @Can(BusinessPolicy, 'manageSettings', businessIdOf)
  @Put(':businessId/logo')
  async setLogo(
    @Param('businessId') businessIdParam: string,
    @Req() request: { body?: unknown },
    @CurrentUser() user: AuthUser,
  ) {
    const businessId = requireUuid(businessIdParam, 'businessId');
    return { business: await this.settings.setLogo(businessId, user, request.body) };
  }

  @Can(BusinessPolicy, 'manageSettings', businessIdOf)
  @Delete(':businessId/logo')
  async removeLogo(@Param('businessId') businessIdParam: string, @CurrentUser() user: AuthUser) {
    const businessId = requireUuid(businessIdParam, 'businessId');
    return { business: await this.settings.removeLogo(businessId, user) };
  }
}

function businessIdOf(context: ExecutionContext): readonly [string] {
  return [context.switchToHttp().getRequest().params.businessId];
}

/**
 * A villa's logo, for the workspace and the guest's bill. No sign-in: a logo
 * is shown to guests anyway, and its key is random. A new upload is a new
 * key, so the answer never changes and may be cached for good.
 */
@Controller('public/logos')
export class PublicLogoController {
  constructor(private readonly settings: BusinessSettingsService) {}

  @Public()
  @Get(':key')
  @Header('cache-control', 'public, max-age=31536000, immutable')
  @Header('x-content-type-options', 'nosniff')
  @Header('content-security-policy', "default-src 'none'")
  @Header('cross-origin-resource-policy', 'cross-origin')
  async read(@Param('key') key: string) {
    const logo = await this.settings.publicLogo(key);
    return new StreamableFile(logo.data, { type: logo.contentType, length: logo.data.length });
  }
}
