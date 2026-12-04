import { Module } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module.js';
import { PoliciesModule } from '../policies/policies.module.js';
import { BookingsController } from './bookings.controller.js';
import { BookingsService } from './bookings.service.js';
import { CheckInController } from './check-in.controller.js';
import { CheckInService } from './check-in.service.js';
import { CheckOutController } from './check-out.controller.js';
import { CheckOutService } from './check-out.service.js';
import { GuestMessagesController, MessageTemplatesController } from './messages.controller.js';
import { MessagesService } from './messages.service.js';

@Module({
  imports: [PoliciesModule, BillingModule],
  controllers: [
    BookingsController,
    CheckInController,
    CheckOutController,
    MessageTemplatesController,
    GuestMessagesController,
  ],
  providers: [BookingsService, CheckInService, CheckOutService, MessagesService],
})
export class BookingsModule {}
