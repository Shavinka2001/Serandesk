import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BusinessStatus, BusinessType, InvitationStatus, MembershipRole, Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service.js';
import { MailService } from '../mail/mail.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthUser } from '../auth/auth.types.js';

/** How long an invitation link stays usable. */
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type InvitationOutcome =
  | { status: 'joined'; businessId: string; businessName: string; role: MembershipRole }
  | { status: 'already_member'; businessId: string; businessName: string; role: MembershipRole };

/**
 * Staff invitations.
 *
 * An invitation is bound to one business, one address and one role, carries an
 * expiry, and can be accepted exactly once. Only the SHA-256 of the token is
 * stored, so the database never holds a working link.
 */
@Injectable()
export class InvitationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
  ) {}

  /**
   * Invites an address to a business.
   *
   * Any invitation already outstanding for the same address is superseded, so
   * at most one link is live at a time. That is also guaranteed by the partial
   * unique index `invitation_one_pending_per_business_email`.
   */
  async invite(
    actor: AuthUser,
    businessId: string,
    input: { email: string; role: MembershipRole },
  ): Promise<{ invitationId: string; email: string; expiresAt: Date }> {
    const email = input.email.normalize('NFC').trim().toLowerCase();

    const business = await this.requireActiveBusiness(businessId);
    if (input.role === MembershipRole.HOUSEKEEPING && business.type !== BusinessType.VILLA) {
      throw new BadRequestException('Housekeeping is for a villa: this workspace has no rooms.');
    }

    const alreadyMember = await this.prisma.membership.findFirst({
      where: { businessId, user: { email } },
    });
    if (alreadyMember) {
      throw new ConflictException('That person is already a member of this business.');
    }

    const token = this.mintToken();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + INVITE_TTL_MS);

    const invitation = await this.prisma.$transaction(async (tx) => {
      await this.supersedePending(tx, businessId, email, now);

      const created = await tx.invitation.create({
        data: {
          businessId,
          email,
          role: input.role,
          tokenHash: token.hash,
          expiresAt,
          invitedByUserId: actor.id,
        },
      });

      await this.audit.record(
        {
          action: 'member.invited',
          actorUserId: actor.id,
          businessId,
          targetEmail: email,
          // The invitation id, never the token.
          metadata: { invitationId: created.id, role: input.role },
        },
        tx,
      );

      return created;
    });

    await this.sendInvite(email, business.displayName, token.raw, expiresAt);

    return { invitationId: invitation.id, email, expiresAt };
  }

  /**
   * Issues a fresh link and invalidates the previous one, so a forwarded or
   * intercepted older link stops working.
   */
  async resend(
    actor: AuthUser,
    businessId: string,
    invitationId: string,
  ): Promise<{ invitationId: string; email: string; expiresAt: Date }> {
    const business = await this.requireActiveBusiness(businessId);

    const current = await this.prisma.invitation.findUnique({ where: { id: invitationId } });
    // Scoped by business id as well as invitation id: an owner of one business
    // must not be able to act on another business's invitation by id.
    if (!current || current.businessId !== businessId) {
      throw new NotFoundException('Invitation not found.');
    }
    if (current.status !== InvitationStatus.PENDING) {
      throw new ConflictException('That invitation is no longer pending.');
    }

    const token = this.mintToken();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + INVITE_TTL_MS);

    const replacement = await this.prisma.$transaction(async (tx) => {
      await this.supersedePending(tx, businessId, current.email, now);

      const created = await tx.invitation.create({
        data: {
          businessId,
          email: current.email,
          role: current.role,
          tokenHash: token.hash,
          expiresAt,
          invitedByUserId: actor.id,
        },
      });

      await this.audit.record(
        {
          action: 'member.invite_resent',
          actorUserId: actor.id,
          businessId,
          targetEmail: current.email,
          metadata: { invitationId: created.id, replaced: current.id },
        },
        tx,
      );

      return created;
    });

    await this.sendInvite(current.email, business.displayName, token.raw, expiresAt);

    return { invitationId: replacement.id, email: current.email, expiresAt };
  }

  async cancel(actor: AuthUser, businessId: string, invitationId: string): Promise<void> {
    const invitation = await this.prisma.invitation.findUnique({ where: { id: invitationId } });
    if (!invitation || invitation.businessId !== businessId) {
      throw new NotFoundException('Invitation not found.');
    }

    // Conditional update: only a still-pending invitation can be cancelled, so
    // two cancel clicks cannot both "succeed" on an already-accepted invite.
    const { count } = await this.prisma.invitation.updateMany({
      where: { id: invitationId, status: InvitationStatus.PENDING },
      data: { status: InvitationStatus.CANCELLED, revokedAt: new Date() },
    });

    if (count === 0) throw new ConflictException('That invitation is no longer pending.');

    await this.audit.record({
      action: 'member.invite_cancelled',
      actorUserId: actor.id,
      businessId,
      targetEmail: invitation.email,
      metadata: { invitationId },
    });
  }

  /**
   * Reads an invitation for the acceptance screen, without consuming it.
   * Returns only what the page needs to explain itself.
   */
  async preview(rawToken: string) {
    const invitation = await this.prisma.invitation.findUnique({
      where: { tokenHash: this.hash(rawToken) },
      include: { business: true },
    });

    if (!invitation) return { valid: false as const, reason: 'unknown' as const };
    if (invitation.status === InvitationStatus.ACCEPTED) {
      return { valid: false as const, reason: 'already_used' as const };
    }
    if (invitation.status !== InvitationStatus.PENDING) {
      return { valid: false as const, reason: 'revoked' as const };
    }
    if (invitation.expiresAt.getTime() <= Date.now()) {
      return { valid: false as const, reason: 'expired' as const };
    }
    if (invitation.business.status === BusinessStatus.SUSPENDED) {
      return { valid: false as const, reason: 'business_suspended' as const };
    }

    return {
      valid: true as const,
      email: invitation.email,
      role: invitation.role,
      businessName: invitation.business.displayName,
    };
  }

  /**
   * Accepts an invitation for the signed-in account.
   *
   * Every one of these must fail closed, and each has a test:
   *   - unknown, expired, cancelled, superseded or already-accepted token;
   *   - a business that has since been suspended;
   *   - an account whose address is not the invited one;
   *   - an account whose address is not verified;
   *   - two requests presenting the same token at once.
   *
   * Single use comes from a conditional UPDATE guarded on PENDING inside the
   * transaction: exactly one caller can move the row out of PENDING, and the
   * membership is created in the same transaction.
   */
  async accept(user: AuthUser, rawToken: string): Promise<InvitationOutcome> {
    const invitation = await this.prisma.invitation.findUnique({
      where: { tokenHash: this.hash(rawToken) },
      include: { business: true },
    });

    if (!invitation) throw new NotFoundException('This invitation link is not valid.');

    if (invitation.status !== InvitationStatus.PENDING) {
      throw new ConflictException(
        invitation.status === InvitationStatus.ACCEPTED
          ? 'This invitation has already been used.'
          : 'This invitation is no longer valid. Ask for a new one.',
      );
    }

    if (invitation.expiresAt.getTime() <= Date.now()) {
      throw new ConflictException('This invitation has expired. Ask for a new one.');
    }

    if (invitation.business.status === BusinessStatus.SUSPENDED) {
      throw new ForbiddenException(
        'This business is suspended, so the invitation cannot be accepted yet.',
      );
    }

    if (!this.sameEmail(user.email, invitation.email)) {
      throw new ForbiddenException({
        message: `This invitation was sent to ${invitation.email}. Sign in as that account to accept it.`,
        error: 'invitation_email_mismatch',
        invitedEmail: invitation.email,
      });
    }

    if (!user.emailVerified) {
      throw new ForbiddenException({
        message: 'Confirm your email address before accepting this invitation.',
        error: 'email_unverified',
      });
    }

    const businessName = invitation.business.displayName;

    try {
      return await this.prisma.$transaction(async (tx) => {
        const claimed = await tx.invitation.updateMany({
          where: { id: invitation.id, status: InvitationStatus.PENDING },
          data: {
            status: InvitationStatus.ACCEPTED,
            acceptedAt: new Date(),
            acceptedByUserId: user.id,
          },
        });

        // Another request got there first; its transaction owns the membership.
        if (claimed.count === 0) {
          throw new ConflictException('This invitation has already been used.');
        }

        await tx.membership.create({
          data: {
            businessId: invitation.businessId,
            userId: user.id,
            role: invitation.role,
            invitedByUserId: invitation.invitedByUserId,
          },
        });

        await this.audit.record(
          {
            action: 'member.joined',
            actorUserId: user.id,
            businessId: invitation.businessId,
            targetUserId: user.id,
            targetEmail: invitation.email,
            metadata: { invitationId: invitation.id, role: invitation.role },
          },
          tx,
        );

        return {
          status: 'joined' as const,
          businessId: invitation.businessId,
          businessName,
          role: invitation.role,
        };
      });
    } catch (error) {
      // Already a member: the invitation is spent and the end state is the one
      // the caller wanted, so report it rather than failing.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return {
          status: 'already_member',
          businessId: invitation.businessId,
          businessName,
          role: invitation.role,
        };
      }
      throw error;
    }
  }

  async listPending(businessId: string) {
    const rows = await this.prisma.invitation.findMany({
      where: { businessId, status: InvitationStatus.PENDING },
      orderBy: { createdAt: 'desc' },
    });

    return rows.map((row) => ({
      id: row.id,
      email: row.email,
      role: row.role,
      expiresAt: row.expiresAt,
      createdAt: row.createdAt,
      expired: row.expiresAt.getTime() <= Date.now(),
    }));
  }

  // -------------------------------------------------------------------------

  private async requireActiveBusiness(businessId: string) {
    const business = await this.prisma.business.findUnique({ where: { id: businessId } });
    if (!business) throw new NotFoundException('Business not found.');
    if (business.status === BusinessStatus.SUSPENDED) {
      throw new ForbiddenException('This business is suspended.');
    }
    return business;
  }

  private async supersedePending(
    tx: Prisma.TransactionClient,
    businessId: string,
    email: string,
    now: Date,
  ): Promise<void> {
    await tx.invitation.updateMany({
      where: { businessId, email, status: InvitationStatus.PENDING },
      data: { status: InvitationStatus.SUPERSEDED, revokedAt: now },
    });
  }

  /** 256 bits of randomness; only the hash is persisted. */
  private mintToken(): { raw: string; hash: string } {
    const raw = randomBytes(32).toString('base64url');
    return { raw, hash: this.hash(raw) };
  }

  private hash(rawToken: string): string {
    return createHash('sha256').update(rawToken).digest('hex');
  }

  /** Length-safe constant-time comparison of two normalised addresses. */
  private sameEmail(a: string, b: string): boolean {
    const left = Buffer.from(a.normalize('NFC').trim().toLowerCase());
    const right = Buffer.from(b.normalize('NFC').trim().toLowerCase());
    return left.length === right.length && timingSafeEqual(left, right);
  }

  private async sendInvite(
    email: string,
    businessName: string,
    rawToken: string,
    expiresAt: Date,
  ): Promise<void> {
    const appUrl = this.config.get<string>('APP_URL') ?? 'http://localhost:3000';
    const url = `${appUrl}/invite?token=${encodeURIComponent(rawToken)}`;

    await this.mail.send({
      to: email,
      subject: `You have been invited to ${businessName} on SeranDesk`,
      actionUrl: url,
      text: [
        `You have been invited to join ${businessName} on SeranDesk as reception staff.`,
        '',
        'Accept the invitation:',
        url,
        '',
        `This link works once and expires at ${expiresAt.toISOString()}.`,
        'You will need to sign in with this email address to accept it.',
      ].join('\n'),
    });
  }
}
