import { Module } from '@nestjs/common';
import { PoliciesModule } from '../policies/policies.module.js';
import { PlatformController } from './platform.controller.js';
import { PlatformService } from './platform.service.js';

@Module({
  imports: [PoliciesModule],
  controllers: [PlatformController],
  providers: [PlatformService],
})
export class PlatformModule {}
