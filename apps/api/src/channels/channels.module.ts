import { Module } from '@nestjs/common';
import { PoliciesModule } from '../policies/policies.module.js';
import { ChannelSyncScheduler } from './channel-sync.scheduler.js';
import { ChannelsController } from './channels.controller.js';
import { ChannelsService } from './channels.service.js';
import { IcalExportController } from './ical-export.controller.js';

@Module({
  imports: [PoliciesModule],
  controllers: [ChannelsController, IcalExportController],
  providers: [ChannelsService, ChannelSyncScheduler],
})
export class ChannelsModule {}
