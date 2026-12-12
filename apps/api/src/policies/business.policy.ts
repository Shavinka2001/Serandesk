import { Policy } from '@nestjs/authorization';
import { BusinessStatus, MembershipRole } from '@prisma/client';
import { MembershipsService } from '../memberships/memberships.service.js';
import type { AuthUser } from '../auth/auth.types.js';

/**
 * Business-level access. Every ability loads the membership from PostgreSQL
 * for the business id in the request, so:
 *
 *   - a business id in a URL proves nothing on its own;
 *   - removing a member revokes access on their next request, from an
 *     already-open session included;
 *   - suspending a business locks out every existing session the same way.
 *
 * A Platform Super Admin is NOT granted business access here. Platform
 * administration is deliberately separate from customer data: a super admin
 * who needs to enter a workspace must be invited to it like anyone else.
 */
@Policy()
export class BusinessPolicy {
  constructor(private readonly memberships: MembershipsService) {}

  /** Any active member may enter the workspace and read its own business. */
  async view(user: AuthUser | null, businessId: string): Promise<boolean> {
    return (await this.activeMembership(user, businessId)) !== null;
  }

  /**
   * Only an Owner may add a room.
   *
   * Reading the list is covered by `view`, so Reception sees the rooms it
   * works with every shift and is refused the write by this.
   */
  async manageRooms(user: AuthUser | null, businessId: string): Promise<boolean> {
    const membership = await this.activeMembership(user, businessId);
    return membership?.role === MembershipRole.OWNER;
  }

  /**
   * Owner and Reception may read this business's bookings, and what hangs
   * off them: bills, messages, prices.
   *
   * Separate from `view`: Housekeeping may enter the workspace and see the
   * rooms, but not the guest list - who is staying, their phone numbers,
   * what they owe. That is the line this ability draws.
   */
  async viewBookings(user: AuthUser | null, businessId: string): Promise<boolean> {
    const membership = await this.activeMembership(user, businessId);
    if (!membership) return false;

    return (
      membership.role === MembershipRole.OWNER ||
      membership.role === MembershipRole.RECEPTION
    );
  }

  /**
   * Every role may read the housekeeping board and move a room along it:
   * Housekeeping cleans, and the desk marks a room it has just seen.
   * The board names no guests, so reading it tells Housekeeping nothing
   * `viewBookings` keeps from them.
   */
  async tidyRooms(user: AuthUser | null, businessId: string): Promise<boolean> {
    const membership = await this.activeMembership(user, businessId);
    if (!membership) return false;

    return (
      membership.role === MembershipRole.OWNER ||
      membership.role === MembershipRole.RECEPTION ||
      membership.role === MembershipRole.HOUSEKEEPING
    );
  }

  /**
   * Owner and Reception may both take a booking.
   *
   * Written as the two roles rather than as "anybody with a membership", so a
   * third role added later has to be named here before it can write a guest's
   * stay into the villa's calendar.
   */
  async createBooking(user: AuthUser | null, businessId: string): Promise<boolean> {
    const membership = await this.activeMembership(user, businessId);
    if (!membership) return false;

    return (
      membership.role === MembershipRole.OWNER ||
      membership.role === MembershipRole.RECEPTION
    );
  }

  /**
   * Owner and Reception may both cancel a booking.
   *
   * Its own ability rather than `createBooking`, although the answer is the
   * same today: cancelling frees a room somebody is counting on, and a role
   * that may take bookings without being trusted to withdraw them is refused
   * by changing this, and nothing else.
   */
  async cancelBooking(user: AuthUser | null, businessId: string): Promise<boolean> {
    const membership = await this.activeMembership(user, businessId);
    if (!membership) return false;

    return (
      membership.role === MembershipRole.OWNER ||
      membership.role === MembershipRole.RECEPTION
    );
  }

  /**
   * Owner and Reception may both change a stay - its room, its dates, the
   * name it is under. Moving a guest is the desk's work as much as taking
   * the booking was.
   */
  async changeBooking(user: AuthUser | null, businessId: string): Promise<boolean> {
    const membership = await this.activeMembership(user, businessId);
    if (!membership) return false;

    return (
      membership.role === MembershipRole.OWNER ||
      membership.role === MembershipRole.RECEPTION
    );
  }

  /**
   * Owner and Reception may both take a room off sale and put it back. The
   * desk is who knows the shower is broken or the owner is coming.
   */
  async blockRooms(user: AuthUser | null, businessId: string): Promise<boolean> {
    const membership = await this.activeMembership(user, businessId);
    if (!membership) return false;

    return (
      membership.role === MembershipRole.OWNER ||
      membership.role === MembershipRole.RECEPTION
    );
  }

  /**
   * Owner and Reception may check a guest in, and read and correct what was
   * recorded. Checking guests in is the desk's work; the identity documents
   * it records are read by nobody outside the business.
   */
  async checkIn(user: AuthUser | null, businessId: string): Promise<boolean> {
    const membership = await this.activeMembership(user, businessId);
    if (!membership) return false;

    return (
      membership.role === MembershipRole.OWNER ||
      membership.role === MembershipRole.RECEPTION
    );
  }

  /**
   * Owner and Reception may check a guest out, and undo a check-out pressed
   * by mistake. Its own ability rather than `checkIn`: it settles the bill,
   * and a role that may greet guests without being trusted with that is
   * refused by changing this, and nothing else.
   */
  async checkOut(user: AuthUser | null, businessId: string): Promise<boolean> {
    const membership = await this.activeMembership(user, businessId);
    if (!membership) return false;

    return (
      membership.role === MembershipRole.OWNER ||
      membership.role === MembershipRole.RECEPTION
    );
  }

  /**
   * Owner and Reception may message a guest over WhatsApp and keep the
   * guest's number on the stay: it is part of looking after the guest.
   */
  async messageGuests(user: AuthUser | null, businessId: string): Promise<boolean> {
    const membership = await this.activeMembership(user, businessId);
    if (!membership) return false;

    return (
      membership.role === MembershipRole.OWNER ||
      membership.role === MembershipRole.RECEPTION
    );
  }

  /**
   * Only an Owner may change the villa's message wording: it speaks for the
   * villa to every guest. Everyone reads it, through `viewBookings`.
   */
  async manageMessages(user: AuthUser | null, businessId: string): Promise<boolean> {
    const membership = await this.activeMembership(user, businessId);
    return membership?.role === MembershipRole.OWNER;
  }

  /** Owner and Reception run a stay's bill: charges, payments, finalising. */
  async handleBills(user: AuthUser | null, businessId: string): Promise<boolean> {
    const membership = await this.activeMembership(user, businessId);
    if (!membership) return false;

    return (
      membership.role === MembershipRole.OWNER ||
      membership.role === MembershipRole.RECEPTION
    );
  }

  /**
   * Only an Owner records a stay that has already ended: a booking whose
   * departure has passed, its check-in after the fact, and cancelling a past
   * stay nobody checked in. It rewrites the villa's history - the reports,
   * the takings - so it is the owner's to do, never the desk's.
   *
   * Not enforced by `@Can` alone: Reception may still book, check in and
   * cancel stays that are not over. The routes ask this ability as well and
   * pass the answer down, where the stay's dates decide whether it matters.
   */
  async recordPastStays(user: AuthUser | null, businessId: string): Promise<boolean> {
    const membership = await this.activeMembership(user, businessId);
    return membership?.role === MembershipRole.OWNER;
  }

  /** Only an Owner reopens a final bill: it changes what a guest was given. */
  async reopenBills(user: AuthUser | null, businessId: string): Promise<boolean> {
    const membership = await this.activeMembership(user, businessId);
    return membership?.role === MembershipRole.OWNER;
  }

  /** Only an Owner changes the menus and their prices. */
  async manageMenu(user: AuthUser | null, businessId: string): Promise<boolean> {
    const membership = await this.activeMembership(user, businessId);
    return membership?.role === MembershipRole.OWNER;
  }

  /**
   * Only an Owner sets what a night costs: room prices and seasons. Everyone
   * reads them, through `viewBookings`, because the desk quotes from them.
   */
  async managePrices(user: AuthUser | null, businessId: string): Promise<boolean> {
    const membership = await this.activeMembership(user, businessId);
    return membership?.role === MembershipRole.OWNER;
  }

  /** Only an Owner sets the house dollar rate or asks for the market one. */
  async manageRates(user: AuthUser | null, businessId: string): Promise<boolean> {
    const membership = await this.activeMembership(user, businessId);
    return membership?.role === MembershipRole.OWNER;
  }

  /**
   * Only an Owner may see or change a room's channel calendars.
   *
   * The room's export address is a secret that opens its calendar to anyone
   * who has it, and the imported calendars decide which nights the room is
   * shut - both are the owner's to give out and to change.
   */
  async manageChannels(user: AuthUser | null, businessId: string): Promise<boolean> {
    const membership = await this.activeMembership(user, businessId);
    return membership?.role === MembershipRole.OWNER;
  }

  /** Only an Owner changes the villa's name, contact details and logo. */
  async manageSettings(user: AuthUser | null, businessId: string): Promise<boolean> {
    const membership = await this.activeMembership(user, businessId);
    return membership?.role === MembershipRole.OWNER;
  }

  /**
   * Only an Owner reads the reports: the villa's takings, room by room and
   * channel by channel, are the owner's business, not the desk's.
   */
  async viewReports(user: AuthUser | null, businessId: string): Promise<boolean> {
    const membership = await this.activeMembership(user, businessId);
    return membership?.role === MembershipRole.OWNER;
  }

  /**
   * Only an Owner reads the activity log: who did what, money and team
   * changes included. It is how an owner checks on the desk, so the desk
   * does not read it.
   */
  async viewActivity(user: AuthUser | null, businessId: string): Promise<boolean> {
    const membership = await this.activeMembership(user, businessId);
    return membership?.role === MembershipRole.OWNER;
  }

  /** Only an Owner may list, invite, resend, cancel or remove team members. */
  async manageTeam(user: AuthUser | null, businessId: string): Promise<boolean> {
    const membership = await this.activeMembership(user, businessId);
    return membership?.role === MembershipRole.OWNER;
  }

  private async activeMembership(user: AuthUser | null, businessId: string) {
    if (!user) return null;
    // Guard-time arguments are unvalidated strings; a malformed id simply
    // matches nothing rather than reaching the database as a bad uuid.
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(businessId)) {
      return null;
    }

    const membership = await this.memberships.resolve(user.id, businessId);
    if (!membership) return null;
    if (membership.businessStatus === BusinessStatus.SUSPENDED) return null;

    return membership;
  }
}
