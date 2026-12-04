import { Module } from '@nestjs/common';
import { PoliciesModule } from '../policies/policies.module.js';
import { RoomsController } from './rooms.controller.js';
import { RoomsService } from './rooms.service.js';
import { WorkspaceRoomsController } from './workspace-rooms.controller.js';

@Module({
  imports: [PoliciesModule],
  controllers: [WorkspaceRoomsController, RoomsController],
  providers: [RoomsService],
})
export class RoomsModule {}
