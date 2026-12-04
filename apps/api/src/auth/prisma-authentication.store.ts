import { Injectable } from '@nestjs/common';
import {
  AuthenticationStorage,
  type EmailTokenPurpose,
  type EmailTokenRecord,
  type EmailTokenStore,
  type SessionRecord,
  type SessionStore,
} from '@nestjs/authentication';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { AUTH_USER_SELECT, type AuthUser } from './auth.types.js';

/**
 * Sessions and mailed tokens, kept in PostgreSQL.
 *
 * Without this, @nestjs/authentication falls back to in-memory stores: every
 * restart would sign everyone out, and the module refuses to boot that way in
 * production. Registration happens in the constructor, which is where
 * `AuthenticationStorage` expects it (the registry locks after all provider
 * constructors have run).
 *
 * Only the SHA-256 of a cookie token or a mailed token is ever stored, so a
 * database reader cannot forge either.
 */
@Injectable()
export class PrismaAuthenticationStore implements SessionStore, EmailTokenStore {
  constructor(
    private readonly prisma: PrismaService,
    storage: AuthenticationStorage,
  ) {
    storage.registerSource({ sessions: this, emailTokens: this });
  }

  // -------------------------------------------------------------------------
  // SessionStore
  // -------------------------------------------------------------------------

  /**
   * Reads the session and its user in one query, handing the user over as
   * `extra` so an authenticated request costs a single round trip.
   */
  async getSession(id: string): Promise<SessionRecord | undefined> {
    const row = await this.prisma.session.findUnique({
      where: { id },
      include: { user: { select: AUTH_USER_SELECT } },
    });

    return row ? this.toSessionRecord(row, row.user) : undefined;
  }

  async createSession(record: SessionRecord): Promise<void> {
    // Opportunistic cleanup keeps the table bounded without a scheduled job.
    await this.prisma.session.deleteMany({ where: { expiresAt: { lte: record.createdAt } } });

    await this.prisma.session.create({
      data: {
        id: record.id,
        userId: record.userId,
        createdAt: record.createdAt,
        expiresAt: record.expiresAt,
        lastActiveAt: record.lastActiveAt,
        mfa: record.mfa ?? null,
        metadata: (record.metadata ?? undefined) as Prisma.InputJsonValue | undefined,
      },
    });
  }

  /**
   * One conditional write, and only forward. A read-then-write would let a
   * request that read the session before a sign-out deleted it resurrect it.
   */
  async touchSession(id: string, lastActiveAt: Date): Promise<void> {
    await this.prisma.session.updateMany({
      where: { id, lastActiveAt: { lt: lastActiveAt } },
      data: { lastActiveAt },
    });
  }

  /** Resolves whether *this* call deleted the row, which session rotation relies on. */
  async deleteSession(id: string): Promise<boolean> {
    const { count } = await this.prisma.session.deleteMany({ where: { id } });
    return count > 0;
  }

  async listUserSessions(userId: string): Promise<SessionRecord[]> {
    const rows = await this.prisma.session.findMany({ where: { userId } });
    return rows.map((row) => this.toSessionRecord(row));
  }

  async deleteUserSessions(userId: string): Promise<void> {
    await this.prisma.session.deleteMany({ where: { userId } });
  }

  // -------------------------------------------------------------------------
  // EmailTokenStore
  // -------------------------------------------------------------------------

  async saveEmailToken(record: EmailTokenRecord): Promise<void> {
    await this.prisma.emailToken.deleteMany({
      where: { expiresAt: { lte: record.createdAt } },
    });

    await this.prisma.emailToken.create({
      data: {
        id: record.id,
        purpose: record.purpose,
        userId: record.userId,
        email: record.email,
        fingerprint: record.fingerprint ?? null,
        createdAt: record.createdAt,
        expiresAt: record.expiresAt,
      },
    });
  }

  /**
   * Atomic get-and-delete, so a link works exactly once no matter how many
   * requests present it at the same moment. `deleteMany` compiles to a single
   * DELETE, and the row count tells us whether this call was the one that won.
   */
  async consumeEmailToken(
    id: string,
    purpose: EmailTokenPurpose,
  ): Promise<EmailTokenRecord | undefined> {
    const rows = await this.prisma.$queryRaw<
      {
        id: string;
        purpose: string;
        user_id: string;
        email: string;
        fingerprint: string | null;
        created_at: Date;
        expires_at: Date;
      }[]
    >`
      DELETE FROM "email_token"
      WHERE "id" = ${id} AND "purpose" = ${purpose}
      RETURNING "id", "purpose", "user_id", "email", "fingerprint", "created_at", "expires_at"
    `;

    const row = rows[0];
    if (!row) return undefined;

    return {
      id: row.id,
      purpose: row.purpose as EmailTokenPurpose,
      userId: row.user_id,
      email: row.email,
      fingerprint: row.fingerprint ?? undefined,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
    };
  }

  async deleteUserEmailTokens(userId: string, purpose: EmailTokenPurpose): Promise<void> {
    await this.prisma.emailToken.deleteMany({ where: { userId, purpose } });
  }

  // -------------------------------------------------------------------------

  private toSessionRecord(
    row: {
      id: string;
      userId: string;
      createdAt: Date;
      expiresAt: Date;
      lastActiveAt: Date;
      mfa: string | null;
      metadata: Prisma.JsonValue | null;
    },
    user?: AuthUser,
  ): SessionRecord {
    return {
      id: row.id,
      userId: row.userId,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      lastActiveAt: row.lastActiveAt,
      mfa: (row.mfa ?? undefined) as SessionRecord['mfa'],
      metadata: (row.metadata ?? undefined) as Record<string, unknown> | undefined,
      extra: user ? { user } : undefined,
    };
  }
}
