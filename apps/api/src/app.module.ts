import { Module } from '@nestjs/common';
import { AuthenticationModule } from '@nestjs/authentication';
import { AuthorizationModule } from '@nestjs/authorization';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ActivityModule } from './activity/activity.module.js';
import { AuditModule } from './audit/audit.module.js';
import { AuthModule } from './auth/auth.module.js';
import { BillingModule } from './billing/billing.module.js';
import { BookingsModule } from './bookings/bookings.module.js';
import { BusinessesModule } from './businesses/businesses.module.js';
import { ChannelsModule } from './channels/channels.module.js';
import { DevModule } from './dev/dev.module.js';
import { HealthModule } from './health/health.module.js';
import { MailModule } from './mail/mail.module.js';
import { MembershipsModule } from './memberships/memberships.module.js';
import { PlatformModule } from './platform/platform.module.js';
import { PoliciesModule } from './policies/policies.module.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { PropertiesModule } from './properties/properties.module.js';
import { ReportsModule } from './reports/reports.module.js';
import { RoomsModule } from './rooms/rooms.module.js';
import { TeamModule } from './team/team.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      // The Neon credentials live in the repository-root .env.local, written by
      // `neon deploy` / `neon env pull` and never committed. Earlier paths win,
      // so Neon's values take precedence over the API's own .env.
      // Paths resolve against the working directory, which npm sets to apps/api
      // for every script in this workspace.
      envFilePath: ['../../.env.local', '../../.env', '.env'],
    }),

    // Authentication must be imported before authorization: the authorization
    // guard reads the user the authentication guard put on the request, and it
    // refuses to start if the order is wrong.
    AuthenticationModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const appUrl = config.get<string>('APP_URL') ?? 'http://localhost:3000';
        const isProduction = config.get<string>('NODE_ENV') === 'production';

        // A Secure cookie (and the __Host- prefix that goes with it) is
        // refused outright by the browser when the site is served over plain
        // HTTP, which is what local development uses: the session cookie was
        // silently dropped and nobody could stay signed in. Secure stays on
        // in production, and for any HTTPS origin, where it belongs.
        const secureCookie = isProduction || appUrl.startsWith('https://');

        return {
          session: {
            // Signed out after two weeks regardless of activity, and after
            // three days of inactivity.
            absoluteTtl: '14d',
            idleTtl: '3d',
            cookie: { secure: secureCookie },
            // The staff app runs on a different origin than the API, so its
            // pages must be allowed to sign in and to make unsafe requests.
            trustedOrigins: [appUrl],
            metadata: (request) => ({
              userAgent: request.headers['user-agent'],
              ip: request.ip,
            }),
          },
          // Pages that receive ?token=... and POST it back. A GET would be
          // burned by mail scanners and link previews following the link.
          emailVerification: { url: `${appUrl}/verify-email` },
          passwordReset: { url: `${appUrl}/reset-password` },
        };
      },
    }),
    AuthorizationModule.forRoot(),

    PrismaModule,
    MailModule,
    AuditModule,
    MembershipsModule,
    PoliciesModule,
    AuthModule,
    BusinessesModule,
    TeamModule,
    PlatformModule,
    HealthModule,
    PropertiesModule,
    RoomsModule,
    BookingsModule,
    BillingModule,
    ChannelsModule,
    ReportsModule,
    ActivityModule,
    DevModule,
  ],
})
export class AppModule {}
