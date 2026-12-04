import { Module } from '@nestjs/common';
import { DevMailController } from './dev-mail.controller.js';

/**
 * Development-only helpers. The controller itself refuses to answer when
 * NODE_ENV is production, so shipping this module cannot expose the inbox.
 */
@Module({
  controllers: [DevMailController],
})
export class DevModule {}
