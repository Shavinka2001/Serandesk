import { Module } from '@nestjs/common';
import { PoliciesModule } from '../policies/policies.module.js';
import {
  BillsController,
  ExchangeRateController,
  MenuController,
  PublicBillController,
} from './billing.controller.js';
import { BillsService } from './bills.service.js';
import { ExchangeRateService } from './exchange-rate.service.js';
import { MenuService } from './menu.service.js';

@Module({
  imports: [PoliciesModule],
  controllers: [MenuController, ExchangeRateController, BillsController, PublicBillController],
  providers: [MenuService, ExchangeRateService, BillsService],
  // Check-out finalises the stay's bill in its own transaction.
  exports: [BillsService],
})
export class BillingModule {}
