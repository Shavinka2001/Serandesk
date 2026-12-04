import { Controller, Get } from '@nestjs/common';
import { Public } from '@nestjs/authentication';
import { PrismaService } from '../prisma/prisma.service.js';

@Controller('health')
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Public liveness check, kept deliberately minimal.
   *
   * It still round-trips the database to decide the status, but reports only
   * that status. The PostgreSQL version, the server clock and any connection
   * error used to be in this response; they are infrastructure detail that an
   * unauthenticated caller has no need for, so they are gone.
   */
  @Public()
  @Get()
  async check() {
    const database = await this.prisma.checkConnection();

    return {
      status: database.connected ? 'ok' : 'degraded',
      service: 'serandesk-api',
      checkedAt: new Date().toISOString(),
    };
  }

  /**
   * Is the process up? Answers without touching the database, on purpose.
   *
   * This is what an uptime pinger calls every few minutes to keep a free host
   * from putting the API to sleep. If it went to the database, the database
   * would never get to scale to zero either, and a free Neon project would
   * spend its whole month of compute keeping itself awake for the pinger.
   */
  @Public()
  @Get('live')
  live() {
    return { status: 'ok', service: 'serandesk-api' };
  }
}
