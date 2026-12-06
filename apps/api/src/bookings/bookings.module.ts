import { Module } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module.js';
import { PoliciesModule } from '../policies/policies.module.js';
import { BookingsController } from './bookings.controller.js';
import { BookingsService } from './bookings.service.js';
import { CancelledStaysService } from './cancelled-stays.service.js';
import { CheckInController } from './check-in.controller.js';
import { CheckInService } from './check-in.service.js';
import { CheckOutController } from './check-out.controller.js';
import { CheckOutService } from './check-out.service.js';
import { HousekeepingController } from './housekeeping.controller.js';
import { HousekeepingService } from './housekeeping.service.js';
import {
  GuestMessagesController,
  MessageTemplatesController,
} from './messages.controller.js';
import { MessagesService } from './messages.service.js';
import { RoomBlocksController } from './room-blocks.controller.js';
import { RoomBlocksService } from './room-blocks.service.js';

@Module({
  imports: [PoliciesModule, BillingModule],
  controllers: [
    BookingsController,
    CheckInController,
    CheckOutController,
    MessageTemplatesController,
    GuestMessagesController,
    RoomBlocksController,
    HousekeepingController,
  ],
  providers: [
    BookingsService,
    CancelledStaysService,
    CheckInService,
    CheckOutService,
    MessagesService,
    RoomBlocksService,
    HousekeepingService,
  ],
})
export class BookingsModule {}
