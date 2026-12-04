import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);

  constructor(config: ConfigService) {
    const url = config.get<string>('DATABASE_URL');

    if (!url) {
      throw new Error(
        'DATABASE_URL is not set. Run "neon env pull" in the repository root to write it into .env.local.',
      );
    }

    // Passed in explicitly rather than read from the ambient environment, so the
    // configured value is always the one used.
    super({ datasources: { db: { url } } });
  }

  async onModuleInit(): Promise<void> {
    try {
      await this.$connect();
      this.logger.log('Connected to Neon Postgres');
    } catch {
      // Do not crash the API when the database is unreachable. The health
      // endpoint reports the real state so the home screen can show it honestly.
      this.logger.error('Could not connect to Neon Postgres on startup');
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }

  /**
   * Round-trips a real query so callers can prove the database is reachable.
   * Returns the Postgres version and the branch's current time; never the
   * connection string.
   */
  async checkConnection(): Promise<{
    connected: boolean;
    serverTime?: string;
    serverVersion?: string;
    error?: string;
  }> {
    try {
      const rows = await this.$queryRaw<{ now: Date; version: string }[]>`
        SELECT now() AS now, version() AS version
      `;
      const row = rows[0];
      return {
        connected: true,
        serverTime: row?.now.toISOString(),
        // Trimmed to the Postgres version, leaving out build/platform detail.
        serverVersion: row?.version.split(' on ')[0],
      };
    } catch (error) {
      return {
        connected: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }
}
