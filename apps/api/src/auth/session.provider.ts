import { Injectable } from '@nestjs/common';
import {
  AuthenticationRegistry,
  SessionCookieProvider,
  type SessionRecord,
} from '@nestjs/authentication';
import { UsersService } from './users.service.js';
import type { AuthUser } from './auth.types.js';

/**
 * Turns the session cookie into the signed-in account.
 *
 * The store joins the user onto the session, so the common case costs no extra
 * query. Returning null ends the session, which is what happens to a deleted
 * account.
 */
@Injectable()
export class SessionAuthProvider extends SessionCookieProvider<AuthUser> {
  constructor(
    private readonly users: UsersService,
    registry: AuthenticationRegistry,
  ) {
    super();
    registry.registerProvider(this);
  }

  protected async validate(session: SessionRecord): Promise<AuthUser | null> {
    // `extra` is the user the store read in the same query on this request, so
    // it is as fresh as a separate lookup would be; the fallback covers a
    // session read that did not carry it.
    return session.extra?.user ?? (await this.users.findById(session.userId));
  }
}
