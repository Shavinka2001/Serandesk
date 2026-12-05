import { Module } from '@nestjs/common';
import { PoliciesModule } from '../policies/policies.module.js';
import { ReportsController } from './reports.controller.js';
import { ReportsService } from './reports.service.js';

@Module({
  imports: [PoliciesModule],
  controllers: [ReportsController],
  providers: [ReportsService],
})
export class ReportsModule {}
