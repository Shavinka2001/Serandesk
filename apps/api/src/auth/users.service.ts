import { ConflictException, Injectable } from '@nestjs/common';
import { PasswordHasher } from '@nestjs/authentication';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { AUTH_USER_SELECT, type AuthUser } from './auth.types.js';

/**
 * Normalises an address the way the authentication package does before it
 * calls `PasswordResetHandler.findUser()`: trimmed, lower-cased, NFC.
 *
 * Every write and every lookup goes through this, so a user who types
 * "Owner@Example.com " at sign-in matches the row created at registration,
 * and an invitation for one address cannot be accepted by a near-miss.
 */
export function normaliseEmail(email: string): string {
  return email.normalize('NFC').trim().toLowerCase();
}

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly hasher: PasswordHasher,
  ) {}

  async findById(id: string): Promise<AuthUser | null> {
    return this.prisma.user.findUnique({ where: { id }, select: AUTH_USER_SELECT });
  }

  async findByEmail(email: string): Promise<AuthUser | null> {
    return this.prisma.user.findUnique({
      where: { email: normaliseEmail(email) },
      select: AUTH_USER_SELECT,
    });
  }

  /**
   * Creates an account with an unverified address.
   *
   * Nothing here grants a business membership or any platform privilege:
   * `isSuperAdmin` keeps its column default of false, and a new account has no
   * memberships until it either creates a business or accepts an invitation.
   */
  async register(input: { email: string; name: string; password: string }): Promise<AuthUser> {
    const email = normaliseEmail(input.email);
    const passwordHash = await this.hasher.hash(input.password);

    try {
      return await this.prisma.user.create({
        data: { email, name: input.name.trim(), passwordHash },
        select: AUTH_USER_SELECT,
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('An account with that email address already exists.');
      }
      throw error;
    }
  }

  /**
   * The account for these credentials, or null.
   *
   * The stored hash is passed to `verify()` even when no account was found, so
   * an unknown address takes the same time as a wrong password and the
   * response cannot be used to enumerate registered addresses.
   */
  async verifyCredentials(email: string, password: string): Promise<AuthUser | null> {
    const found = await this.prisma.user.findUnique({
      where: { email: normaliseEmail(email) },
      select: { ...AUTH_USER_SELECT, passwordHash: true },
    });

    const valid = await this.hasher.verify(password, found?.passwordHash);
    if (!valid || !found) return null;

    const { passwordHash, ...user } = found;

    // Re-hash while the plaintext is in hand, if the cost settings have moved on.
    if (passwordHash && this.hasher.needsRehash(passwordHash)) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { passwordHash: await this.hasher.hash(password) },
      });
    }

    return user;
  }

  /** Used by the password-reset handler. The hash never leaves this service otherwise. */
  async findCredentials(
    email: string,
  ): Promise<{ id: string; email: string; passwordHash: string | null } | null> {
    return this.prisma.user.findUnique({
      where: { email: normaliseEmail(email) },
      select: { id: true, email: true, passwordHash: true },
    });
  }

  async updatePassword(userId: string, passwordHash: string): Promise<void> {
    await this.prisma.user.update({ where: { id: userId }, data: { passwordHash } });
  }

  /**
   * Conditional update: marks the address verified only while it is still the
   * address the link was sent to, so a link mailed before an address change
   * verifies nothing.
   */
  async markVerified(userId: string, email: string): Promise<boolean> {
    const { count } = await this.prisma.user.updateMany({
      where: { id: userId, email: normaliseEmail(email) },
      data: { emailVerified: true },
    });
    return count > 0;
  }
}
