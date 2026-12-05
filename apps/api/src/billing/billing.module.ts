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
import { RoomPricesController } from './room-prices.controller.js';
import { RoomPricesService } from './room-prices.service.js';

@Module({
  imports: [PoliciesModule],
  controllers: [
    MenuController,
    ExchangeRateController,
    BillsController,
    PublicBillController,
    RoomPricesController,
  ],
  providers: [MenuService, ExchangeRateService, BillsService, RoomPricesService],
  // Check-out finalises the stay's bill in its own transaction; bookings
  // price a new stay's bill and reprice a moved one.
  exports: [BillsService, RoomPricesService],
})
export class BillingModule {}
