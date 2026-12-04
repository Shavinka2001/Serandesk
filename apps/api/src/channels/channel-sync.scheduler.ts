import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ChannelsService } from './channels.service.js';

/** How long after start-up the first round runs, so boot is not slowed. */
const FIRST_ROUND_MS = 30_000;

/**
 * Reads the channels' calendars on a timer.
 *
 * Every `ICAL_SYNC_MINUTES` (15 by default) each feed not read in that time is
 * read once. Airbnb, Booking.com, Agoda and Expedia refresh their own copies of
 * our calendar on their own schedule, so reading theirs more often than this
 * buys little.
 *
 * `ICAL_SYNC_MINUTES=0` turns the timer off; feeds are then read only when an
 * owner presses "Sync now". It is off by default under the tests, which read
 * feeds explicitly and must not have a timer racing them.
 *
 * A plain interval rather than a scheduling library: one job, one period, and
 * the claim in `ChannelsService.syncDue` already keeps two API processes from
 * reading the same feed in the same round.
 */
@Injectable()
export class ChannelSyncScheduler implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(ChannelSyncScheduler.name);
  private interval: NodeJS.Timeout | null = null;
  private first: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly channels: ChannelsService,
    private readonly config: ConfigService,
  ) {}

  private minutes(): number {
    const configured = this.config.get<string>('ICAL_SYNC_MINUTES');
    if (configured === undefined || configured.trim() === '') {
      return process.env.NODE_ENV === 'test' ? 0 : 15;
    }

    const value = Number(configured);
    return Number.isFinite(value) && value > 0 ? value : 0;
  }

  onApplicationBootstrap(): void {
    const minutes = this.minutes();
    if (minutes === 0) {
      this.logger.log('Calendar sync timer is off (ICAL_SYNC_MINUTES=0).');
      return;
    }

    this.first = setTimeout(() => void this.round(minutes), FIRST_ROUND_MS);
    this.interval = setInterval(() => void this.round(minutes), minutes * 60_000);

    // Neither timer keeps the process alive on its own.
    this.first.unref();
    this.interval.unref();

    this.logger.log(`Calendar sync runs every ${minutes} minutes.`);
  }

  onApplicationShutdown(): void {
    if (this.first) clearTimeout(this.first);
    if (this.interval) clearInterval(this.interval);
  }

  private async round(minutes: number): Promise<void> {
    // A slow round is not overlapped by the next one.
    if (this.running) return;
    this.running = true;

    try {
      // A little under the period, so a feed read at the end of the last
      // round is still due at the start of this one.
      const read = await this.channels.syncDue(Math.max(minutes - 1, 1));
      if (read > 0) this.logger.log(`Read ${read} channel calendar(s).`);
    } catch (error) {
      this.logger.error('Calendar sync round failed', error as Error);
    } finally {
      this.running = false;
    }
  }
}
