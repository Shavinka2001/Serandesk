import { Module } from '@nestjs/common';
import { MembershipsModule } from '../memberships/memberships.module.js';
import { PoliciesModule } from '../policies/policies.module.js';
import { BusinessSettingsService } from './business-settings.service.js';
import { BusinessesController, PublicLogoController } from './businesses.controller.js';
import { BusinessesService } from './businesses.service.js';

@Module({
  imports: [MembershipsModule, PoliciesModule],
  controllers: [BusinessesController, PublicLogoController],
  providers: [BusinessesService, BusinessSettingsService],
  exports: [BusinessesService],
})
export class BusinessesModule {}
