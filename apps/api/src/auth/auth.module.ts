import { Module } from '@nestjs/common';
import { MembershipsModule } from '../memberships/memberships.module.js';
import { PoliciesModule } from '../policies/policies.module.js';
import {
  SeranDeskEmailVerificationHandler,
  SeranDeskPasswordResetHandler,
} from './account.handlers.js';
import { AuthController } from './auth.controller.js';
import { PrismaAuthenticationStore } from './prisma-authentication.store.js';
import { SessionAuthProvider } from './session.provider.js';
import { UsersService } from './users.service.js';

/**
 * Wires the application side of @nestjs/authentication:
 *
 *   - PrismaAuthenticationStore registers the sessions and emailTokens stores,
 *     so neither falls back to the in-memory default;
 *   - SessionAuthProvider turns the session cookie into a user;
 *   - the two handlers deliver verification and reset links and write the
 *     users table.
 *
 * Each registers itself from its constructor, so all three must be providers
 * here even though nothing injects them.
 */
@Module({
  imports: [MembershipsModule, PoliciesModule],
  controllers: [AuthController],
  providers: [
    UsersService,
    PrismaAuthenticationStore,
    SessionAuthProvider,
    SeranDeskEmailVerificationHandler,
    SeranDeskPasswordResetHandler,
  ],
  exports: [UsersService],
})
export class AuthModule {}
