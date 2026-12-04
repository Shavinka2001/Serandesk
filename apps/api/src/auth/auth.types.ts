import type { User } from '@prisma/client';

/**
 * The signed-in account as the rest of the app sees it.
 *
 * Deliberately omits `passwordHash`: the value never leaves the users service,
 * so it cannot reach a log line, a policy or a response body by accident.
 */
export type AuthUser = Omit<User, 'passwordHash'>;

/** Columns of `user` that make up {@link AuthUser}, for Prisma `select`. */
export const AUTH_USER_SELECT = {
  id: true,
  email: true,
  name: true,
  emailVerified: true,
  isSuperAdmin: true,
  createdAt: true,
  updatedAt: true,
} as const;

/**
 * Types `@CurrentUser()`, `AuthenticationContext.user` and the `extra` that
 * the session store reads alongside each session.
 */
declare module '@nestjs/authentication' {
  interface AuthenticationTypes {
    user: AuthUser;
    sessionExtra: { user: AuthUser };
  }
}
