import { Module } from '@nestjs/common';
import { PoliciesModule } from '../policies/policies.module.js';
import { ActivityController } from './activity.controller.js';
import { ActivityService } from './activity.service.js';

@Module({
  imports: [PoliciesModule],
  controllers: [ActivityController],
  providers: [ActivityService],
})
export class ActivityModule {}
