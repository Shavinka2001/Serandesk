/**
 * Browser-side client for the SeranDesk API.
 *
 * The session lives in an HttpOnly cookie that the API sets, so every call
 * sends credentials and no token is ever handled by this code. Nothing secret
 * passes through here: only the API address, which is public by nature.
 */

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000/api';

export type ApiResult<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; error: string; code?: string; detail?: Record<string, unknown> };

export type MembershipRole = 'OWNER' | 'RECEPTION' | 'HOUSEKEEPING';

/** The roles an Owner may invite. */
export type InvitableRole = Exclude<MembershipRole, 'OWNER'>;
export type BusinessType = 'VILLA' | 'RESTAURANT';
export type BusinessStatus = 'ACTIVE' | 'SUSPENDED';

/**
 * Where a booking came from.
 *
 * Typed by hand at the desk, or - for a room with a channel calendar added -
 * read from that channel's iCal feed, in which case `imported` is true.
 */
export type BookingSource = 'DIRECT' | 'AIRBNB' | 'BOOKING_COM' | 'AGODA' | 'EXPEDIA' | 'OTHER';

export type Me = {
  user: {
    id: string;
    email: string;
    name: string;
    emailVerified: boolean;
    isSuperAdmin: boolean;
  };
  memberships: {
    businessId: string;
    role: MembershipRole;
    business: {
      id: string;
      displayName: string;
      slug: string;
      type: BusinessType;
      status: BusinessStatus;
    };
  }[];
};

/** A villa's logo: served from the API under a key that changes with each upload. */
export type BusinessLogo = { key: string; width: number; height: number };

/** The business as its own workspace reads it: identity, contact details, logo. */
export type BusinessProfile = Me['memberships'][number]['business'] & {
  timezone: string;
  currency: string;
  /** Printed on the guest's bill; null when not set. Lines are separated by "\n". */
  address: string | null;
  /** E.164, like "+94771234567". */
  contactPhone: string | null;
  contactEmail: string | null;
  logo: BusinessLogo | null;
};

/** Where a logo is shown from. The address never changes for one upload. */
export function logoUrl(logo: BusinessLogo): string {
  return `${API_URL}/public/logos/${logo.key}`;
}

/** One property of a business: the physical villa or restaurant itself. */
export type Property = {
  id: string;
  name: string;
  kind: string;
  locality: string | null;
  country: string | null;
};

/**
 * One room of a property.
 *
 * `name` is a name or a number - whichever that property uses - stored and
 * shown exactly as it was typed, trimmed.
 */
export type Room = {
  id: string;
  name: string;
  createdAt: string;
};

/**
 * One saved stay.
 *
 * `arrival` and `departure` are the property's own calendar dates as
 * `YYYY-MM-DD`, never instants: they are shown and sent exactly as the API
 * holds them, so no browser time zone can move a guest to another day.
 * `departure` is the check-out day and is not one of the nights.
 */
export type Booking = {
  id: string;
  roomId: string;
  roomName: string;
  guestName: string;
  arrival: string;
  departure: string;
  nights: number;
  source: BookingSource;
  /** The channel's own confirmation number, or null. Never a blank string. */
  channelReference: string | null;
  /** CONFIRMED holds the room; CANCELLED is kept as a record only. */
  status: 'CONFIRMED' | 'CANCELLED';
  cancelledAt: string | null;
  /**
   * Read from a channel's calendar. Cancelled on that channel, never here:
   * the next sync withdraws it.
   */
  imported: boolean;
  /** When the guest checked in at the desk; null until then. */
  checkedInAt: string | null;
  /** When the guest checked out; null while they are still in house. */
  checkedOutAt: string | null;
  /** The guest's WhatsApp number in international form ("+94771234567"), or null. */
  guestPhone: string | null;
  /** Which WhatsApp messages have been opened for this stay, each once. */
  messagesSent: MessageKind[];
  createdAt: string;
};

export type MessageKind = 'BOOKING_CONFIRMATION' | 'PRE_ARRIVAL' | 'WELCOME' | 'THANK_YOU' | 'BILL';

/* ---------------------------------------------------------------- *
 * Billing. Money is integer cents; a rate is ten-thousandths of a
 * rupee per dollar (298.5 is 2985000).
 * ---------------------------------------------------------------- */

export type MenuSection = 'FREE_BREAKFAST' | 'PAID';

export type MenuItem = {
  id: string;
  section: MenuSection;
  name: string;
  description: string | null;
  /** Rupee cents; 0 on the free breakfast menu. */
  price: number;
  active: boolean;
};

export type RateView = {
  currency: 'USD';
  /** What bills use now; null when there is no rate at all. */
  rate: number | null;
  source: 'HOUSE' | 'MARKET' | null;
  market: { rate: number; asOf: string } | null;
  house: { rate: number; setAt: string | null; setBy: { id: string; name: string } | null } | null;
};

export type Currency = 'LKR' | 'USD';

/** Consecutive nights at one price, in a quote. */
export type PriceRun = {
  from: string;
  nights: number;
  amount: number | null;
  season: { id: string; name: string } | null;
};

/** What a stay costs in one room at the room prices. */
export type StayQuote = {
  currency: Currency;
  nights: number;
  /** Minor units; null when some night has no price. */
  total: number | null;
  missingNights: number;
  runs: PriceRun[];
};

export type RateSeason = {
  id: string;
  name: string;
  /** First night priced. */
  start: string;
  /** First night after the season. */
  end: string;
  nights: number;
  rates: { roomId: string; amount: number }[];
};

export type RoomPrices = {
  currency: Currency;
  rooms: { id: string; name: string; nightlyRate: number | null }[];
  seasons: RateSeason[];
};

/** What repricing a moved stay did to its bill's room charge. */
export type BillRepriced = {
  amount: number;
  currency: Currency;
  previous: { amount: number | null; currency: Currency };
};
export type PaymentCollector = 'VILLA' | 'CHANNEL';
export type PaymentMethod = 'CASH' | 'CARD' | 'BANK_TRANSFER' | 'OTHER';

export type BillTotals = {
  room: number | null;
  extras: number;
  total: number | null;
  paidToChannel: number | null;
  villaCharges: number | null;
  paid: number;
  due: number | null;
};

export type Bill = {
  bookingId: string;
  status: 'OPEN' | 'FINAL';
  invoiceNumber: string | null;
  finalizedAt: string | null;
  finalizedBy: { id: string; name: string } | null;
  room: {
    amount: number | null;
    currency: Currency;
    collectedBy: PaymentCollector;
    rate: number | null;
    rateLocked: boolean;
    /** Worked out from the room prices, and follows the stay when it moves. */
    fromPrices: boolean;
    /** The stay at today's room prices; null for a channel's stay. */
    quote: StayQuote | null;
  };
  lines: {
    id: string;
    description: string;
    menuItemId: string | null;
    unitPrice: number;
    quantity: number;
    total: number;
    createdAt: string;
  }[];
  payments: {
    id: string;
    amount: number;
    method: PaymentMethod;
    note: string | null;
    receivedAt: string;
    receivedBy: { id: string; name: string } | null;
  }[];
  totals: BillTotals;
  /** What stands between the bill and finalising it, one sentence each. */
  problems: string[];
  publicToken: string;
};

/** The bill as the guest sees it through their link. */
export type PublicBill = {
  villa: string;
  villaContact: { address: string | null; phone: string | null; email: string | null };
  villaLogo: BusinessLogo | null;
  guestName: string;
  roomName: string;
  arrival: string;
  departure: string;
  nights: number;
  source: BookingSource;
  status: 'OPEN' | 'FINAL';
  invoiceNumber: string | null;
  finalizedAt: string | null;
  room: Bill['room'];
  lines: { description: string; unitPrice: number; quantity: number; total: number }[];
  payments: { amount: number; method: PaymentMethod; receivedAt: string }[];
  totals: BillTotals;
};

export type MessageTemplate = {
  kind: MessageKind;
  body: string;
  /** False while the villa uses the standard wording. */
  custom: boolean;
  standard: string;
  updatedAt: string | null;
};

export type GuestMessage = {
  id: string;
  kind: MessageKind;
  sentAt: string;
  sentBy: { id: string; name: string } | null;
};

/** What was recorded when the guest left. */
export type CheckOutRecord = {
  checkedOutAt: string;
  checkedOutBy: { id: string; name: string } | null;
  /** Rupee cents still owed when the guest left; 0 when settled in full. */
  balanceDue: number;
  /** How that balance will be settled; null when nothing was owed. */
  balanceNote: string | null;
};

export type IdentityDocument = 'PASSPORT' | 'NATIONAL_ID' | 'DRIVING_LICENCE';

/** What the desk sends to check a guest in, or to correct the details. */
export type CheckInForm = {
  fullName: string;
  /** ISO 3166 two-letter code, such as LK or DE. */
  nationality: string;
  documentType: IdentityDocument;
  documentNumber: string;
  phone: string | null;
  email: string | null;
  adults: number;
  children: number;
  companions: string[];
  notes: string | null;
};

/** What was recorded at check-in, read back one stay at a time. */
export type CheckInRecord = CheckInForm & {
  checkedInAt: string;
  checkedInBy: { id: string; name: string } | null;
  updatedAt: string;
};

/** A channel a room's calendar can be imported from: every source but DIRECT. */
export type Channel = Exclude<BookingSource, 'DIRECT'>;

/** A stay in a channel's calendar that clashes with one already here. */
export type ChannelConflict = {
  uid: string;
  arrival: string;
  departure: string;
  summary: string;
};

/** One channel calendar imported into a room. */
export type ChannelFeed = {
  id: string;
  channel: Channel;
  url: string;
  lastSyncedAt: string | null;
  lastAttemptAt: string | null;
  /** Why the last read failed, as a sentence, or null after a success. */
  lastError: string | null;
  conflicts: ChannelConflict[];
  upcomingStays: number;
  /** The address to give this channel: the room's calendar less its own stays. */
  exportUrl: string;
};

/** A room free for the whole of the stay that was asked about. */
/** Why a room is off sale. */
export type RoomBlockReason = 'MAINTENANCE' | 'OWNER_USE' | 'OTHER';

/**
 * Nights a room is taken off sale without a guest. The same half-open pair
 * as a stay: `start` is the first night held, `end` the first free again.
 */
export type RoomBlock = {
  id: string;
  roomId: string;
  roomName: string;
  start: string;
  end: string;
  nights: number;
  reason: RoomBlockReason;
  note: string | null;
  createdByName: string | null;
  createdAt: string;
};

export type AvailableRoom = {
  id: string;
  name: string;
};

export type TeamMember = {
  userId: string;
  email: string;
  name: string;
  emailVerified: boolean;
  role: MembershipRole;
  joinedAt: string;
  invitedBy: { id: string; name: string; email: string } | null;
};

export type PendingInvitation = {
  id: string;
  email: string;
  role: MembershipRole;
  expiresAt: string;
  createdAt: string;
  expired: boolean;
};

export type HousekeepingStatus = 'DIRTY' | 'CLEANING' | 'CLEAN';

export type HousekeepingRoom = {
  id: string;
  name: string;
  status: HousekeepingStatus;
  /** When the status last changed; null for a room nobody has touched. */
  changedAt: string | null;
  changedBy: string | null;
  note: string | null;
  /** A stay leaving today: whether the guest has gone yet, and when. */
  leaving: { checkedOut: boolean; at: string | null } | null;
  /** A stay arriving today: whether the guest is in yet. */
  arriving: { checkedIn: boolean } | null;
  /** Somebody is checked in and has not checked out. */
  occupied: boolean;
  /** A checked-in guest stays tonight and is not leaving today. */
  staying: boolean;
  /** Off sale today; `end` is the first night free again. */
  blocked: { reason: RoomBlockReason; end: string } | null;
  /** The next day a guest arrives, after today. */
  nextArrival: string | null;
};

export type HousekeepingBoard = {
  today: string;
  timezone: string;
  rooms: HousekeepingRoom[];
};

/** One month of a villa in figures; money in rupee cents. */
export type MonthReport = {
  month: string;
  from: string;
  to: string;
  days: number;
  phase: 'past' | 'current' | 'future';
  currency: 'LKR';
  timezone: string;
  rate: number | null;
  rooms: number;
  occupancy: {
    roomNights: number;
    blockedNights: number;
    sellableNights: number;
    soldNights: number;
    rate: number | null;
  };
  revenue: {
    room: number;
    extras: number;
    total: number;
    adr: number | null;
    revpar: number | null;
    collectedByVilla: number;
    collectedByChannel: number;
    unpriced: { stays: number; nights: number; needRate: number };
  };
  payments: { total: number; byMethod: Record<PaymentMethod, number> };
  stays: { count: number; arrivals: number; averageNights: number | null; cancellations: number };
  sources: { source: BookingSource; stays: number; nights: number; revenue: number; share: number }[];
  byRoom: {
    id: string;
    name: string;
    soldNights: number;
    blockedNights: number;
    occupancy: number | null;
    revenue: number;
  }[];
  daily: { date: string; sold: number; blocked: number }[];
  previous: {
    month: string;
    occupancy: number | null;
    soldNights: number;
    roomRevenue: number;
    total: number;
    adr: number | null;
    revpar: number | null;
  };
};

/** A stay that was cancelled, kept as a record. Money in rupee cents. */
export type CancelledStay = {
  id: string;
  guestName: string;
  room: { id: string; name: string };
  arrival: string;
  departure: string;
  nights: number;
  source: BookingSource;
  channelReference: string | null;
  cancelledAt: string;
  cancelledBy: { id: string; name: string } | null;
  withdrawnByChannel: boolean;
  bookedAt: string;
  bookedBy: { id: string; name: string } | null;
  paid: number;
  invoiceNumber: string | null;
};

export type CancelledList = {
  timezone: string;
  total: number;
  bookings: CancelledStay[];
  nextCursor: string | null;
};

export type ActivityKind = 'bookings' | 'money' | 'rooms' | 'team' | 'settings';

/** One line of the activity log. `details` holds only the fields chosen for `action`. */
export type ActivityEntry = {
  id: string;
  action: string;
  at: string;
  actor: { id: string; name: string } | null;
  automatic: boolean;
  booking: { id: string; guestName: string; status: 'CONFIRMED' | 'CANCELLED' } | null;
  room: { id: string; name: string } | null;
  target: { name: string | null; email: string | null } | null;
  details: Record<string, string | number | boolean | null>;
};

export type ActivityPage = {
  timezone: string;
  entries: ActivityEntry[];
  nextCursor: string | null;
  people: { id: string; name: string }[];
};

async function call<T>(
  path: string,
  init: { method?: string; body?: unknown; keepalive?: boolean; raw?: Blob } = {},
): Promise<ApiResult<T>> {
  let response: Response;

  try {
    response = await fetch(`${API_URL}${path}`, {
      method: init.method ?? 'GET',
      headers: init.raw
        ? { 'content-type': init.raw.type }
        : init.body === undefined
          ? undefined
          : { 'content-type': 'application/json' },
      body: init.raw ?? (init.body === undefined ? undefined : JSON.stringify(init.body)),
      // Sends and receives the session cookie across the API origin.
      credentials: 'include',
      cache: 'no-store',
      keepalive: init.keepalive,
    });
  } catch {
    return {
      ok: false,
      status: 0,
      error: 'Could not reach the SeranDesk API. Is it running?',
    };
  }

  const text = await response.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }

  if (response.ok) {
    return { ok: true, status: response.status, data: (parsed ?? null) as T };
  }

  const payload = (parsed ?? {}) as Record<string, unknown>;

  return {
    ok: false,
    status: response.status,
    error: messageFrom(payload, response.status),
    code: typeof payload.error === 'string' ? payload.error : undefined,
    detail: payload,
  };
}

/** Nest wraps some errors; pull out something a person can read. */
function messageFrom(payload: Record<string, unknown>, status: number): string {
  if (typeof payload.message === 'string') return payload.message;
  if (Array.isArray(payload.message)) return payload.message.join(', ');
  if (status === 401) return 'Please sign in to continue.';
  if (status === 403) return 'You do not have access to this.';
  return 'Something went wrong. Please try again.';
}

export const api = {
  register: (body: { email: string; name: string; password: string }) =>
    call<{ user: Me['user'] }>('/auth/register', { method: 'POST', body }),

  signIn: (body: { email: string; password: string }) =>
    call<Me>('/auth/sign-in', { method: 'POST', body }),

  signOut: () => call<{ signedOut: boolean }>('/auth/sign-out', { method: 'POST' }),

  me: () => call<Me>('/auth/me'),

  verifyEmail: (token: string) =>
    call<{ email: string; emailVerified: boolean }>('/auth/verify-email', {
      method: 'POST',
      body: { token },
    }),

  resendVerification: () =>
    call<{ sent: boolean }>('/auth/resend-verification', { method: 'POST' }),

  forgotPassword: (email: string) =>
    call<{ accepted: boolean }>('/auth/forgot-password', { method: 'POST', body: { email } }),

  resetPassword: (token: string, password: string) =>
    call<{ reset: boolean }>('/auth/reset-password', { method: 'POST', body: { token, password } }),

  createBusiness: (body: { name: string; type: BusinessType }) =>
    call<{ business: Me['memberships'][number]['business']; created: boolean }>('/businesses', {
      method: 'POST',
      body,
    }),

  business: (businessId: string) =>
    call<{ business: BusinessProfile; role: MembershipRole }>(`/businesses/${businessId}`),

  /** Owner. A field left out is kept; null or "" clears it. A 400 carries `detail.errors`. */
  updateBusiness: (
    businessId: string,
    body: {
      displayName?: string;
      address?: string | null;
      contactPhone?: string | null;
      contactEmail?: string | null;
    },
  ) => call<{ business: BusinessProfile }>(`/businesses/${businessId}`, { method: 'PATCH', body }),

  /** Owner. The image itself: PNG, JPEG or WebP, at most 512 KB. */
  uploadLogo: (businessId: string, image: Blob) =>
    call<{ business: BusinessProfile }>(`/businesses/${businessId}/logo`, {
      method: 'PUT',
      raw: image,
    }),

  /** Owner. Removing a logo that is already gone answers the same. */
  removeLogo: (businessId: string) =>
    call<{ business: BusinessProfile }>(`/businesses/${businessId}/logo`, { method: 'DELETE' }),

  properties: (businessId: string) =>
    call<{ properties: Property[] }>(`/businesses/${businessId}/properties`),

  /**
   * This workspace's property and its rooms.
   *
   * Read-only: a workspace whose property has not been created yet answers
   * `property: null` rather than having one written by a page load.
   */
  workspaceRooms: (businessId: string) =>
    call<{ property: { id: string; name: string } | null; rooms: Room[] }>(
      `/businesses/${businessId}/rooms`,
    ),

  /**
   * Adds a room, and the property to hold it when the workspace has none.
   * Both are written in one transaction by the API, and repeating the call is
   * safe: the name is held to one per property.
   */
  addRoom: (businessId: string, name: string) =>
    call<{
      property: { id: string; name: string };
      room: Room;
      createdProperty: boolean;
    }>(`/businesses/${businessId}/rooms`, { method: 'POST', body: { name } }),

  rooms: (businessId: string, propertyId: string) =>
    call<{ rooms: Room[] }>(`/businesses/${businessId}/properties/${propertyId}/rooms`),

  /**
   * Adds one room. The name is sent as typed; the API trims it and is the
   * authority on whether it is already in use at this property.
   */
  createRoom: (businessId: string, propertyId: string, name: string) =>
    call<{ room: Room }>(`/businesses/${businessId}/properties/${propertyId}/rooms`, {
      method: 'POST',
      body: { name },
    }),

  /**
   * The stays that have not finished yet, soonest arrival first.
   *
   * `today` and `timezone` come from the API rather than the browser, so what
   * counts as upcoming - and the earliest departure a form will accept - is
   * measured on the property's own calendar.
   */
  bookings: (businessId: string) =>
    call<{ timezone: string; today: string; bookings: Booking[] }>(
      `/businesses/${businessId}/bookings`,
    ),

  /**
   * One day at the front desk: the arrivals and the departures.
   *
   * `date` is optional, and leaving it out is the right thing on first load:
   * the API answers with today on the property's own wall calendar, so a
   * laptop whose clock or time zone is wrong cannot open the desk on the
   * wrong day. `today` comes back beside the `date` that was answered, which
   * is what lets the screen say "today" and "tomorrow" in the property's
   * terms — and what corrects a tab left open across midnight in Colombo.
   *
   * Two empty lists are a successful answer and mean a quiet day. A failed
   * call is a different thing, and the screen must never show one as the
   * other.
   */
  bookingDay: (businessId: string, date?: string) =>
    call<{
      timezone: string;
      today: string;
      date: string;
      arrivals: Booking[];
      departures: Booking[];
      /** Guests mid-stay: arrived before the day and leaving after it. */
      staying: Booking[];
    }>(
      `/businesses/${businessId}/bookings/day` + (date ? `?date=${encodeURIComponent(date)}` : ''),
    ),

  /**
   * The room timeline: every room, and the stays holding a night in the
   * `days` nights from `from` (the API's today when left out). `to` is the
   * day after the last one shown. Rooms with nothing booked come back too:
   * an empty row is the answer the desk is looking for.
   */
  calendar: (businessId: string, options: { from?: string; days?: number } = {}) => {
    const query = new URLSearchParams();
    if (options.from) query.set('from', options.from);
    if (options.days) query.set('days', String(options.days));
    const suffix = query.size ? `?${query.toString()}` : '';

    return call<{
      timezone: string;
      today: string;
      from: string;
      to: string;
      days: number;
      rooms: AvailableRoom[];
      bookings: Booking[];
      blocks: RoomBlock[];
    }>(`/businesses/${businessId}/bookings/calendar${suffix}`);
  },

  /**
   * Takes nights of one room off sale. `requestKey` belongs to the
   * submission, as for a booking: a retry answers with the block it made.
   * A 409 is a guest already on those nights, or a block already there.
   */
  createRoomBlock: (
    businessId: string,
    body: {
      roomId: string;
      start: string;
      end: string;
      reason: RoomBlockReason;
      note?: string | null;
      requestKey: string;
    },
  ) =>
    call<{ block: RoomBlock; duplicate: boolean }>(`/businesses/${businessId}/room-blocks`, {
      method: 'POST',
      body,
    }),

  /**
   * Puts a room back on sale. A block still to come is deleted (`deleted`);
   * one under way ends today (`ended`). A 404 is a block already gone.
   */
  removeRoomBlock: (businessId: string, blockId: string) =>
    call<{ outcome: 'deleted' | 'ended'; block: RoomBlock }>(
      `/businesses/${businessId}/room-blocks/${blockId}`,
      { method: 'DELETE' },
    ),

  /**
   * The rooms free for the whole stay.
   *
   * An empty `rooms` array is a successful answer and means nothing is free;
   * a failed call is a different thing entirely, and the caller must not let
   * the two collapse into each other.
   */
  availability: (
    businessId: string,
    arrival: string,
    departure: string,
    /** A stay being moved, which does not stand in its own way. */
    excludeBooking?: string,
  ) =>
    call<{
      arrival: string;
      departure: string;
      nights: number;
      rooms: (AvailableRoom & { price: StayQuote | null })[];
    }>(
      `/businesses/${businessId}/bookings/availability` +
        `?arrival=${encodeURIComponent(arrival)}&departure=${encodeURIComponent(departure)}` +
        (excludeBooking ? `&excludeBooking=${encodeURIComponent(excludeBooking)}` : ''),
    ),

  /**
   * Takes one booking.
   *
   * `requestKey` is this submission's own id and must be the same on a retry
   * of the same submission: that is what makes a lost response safe to resend,
   * because the API answers with the booking the first attempt made and marked
   * `duplicate`. A new key asks for a second booking.
   *
   * A 409 means the room went to somebody else between the availability read
   * and the confirmation. The dates and the guest name are still good - the
   * room is not.
   */
  createBooking: (
    businessId: string,
    body: {
      roomId: string;
      guestName: string;
      arrival: string;
      departure: string;
      source: BookingSource;
      /** Only for a channel: a direct booking is refused one. */
      channelReference?: string | null;
      /** Optional; refused with `detail.errors.guestPhone` if it cannot be a number. */
      guestPhone?: string | null;
      requestKey: string;
    },
  ) =>
    call<{ booking: Booking; duplicate: boolean }>(`/businesses/${businessId}/bookings`, {
      method: 'POST',
      body,
    }),

  /**
   * Changes a stay: any of its room, dates and name; what is left out stays.
   *
   * `changed` is false when the stay already was what was sent.
   * `billRepriced` is the room charge priced again from the room prices;
   * `billNeedsReview` says the nights changed under a room charge typed for
   * the old stay (or the new nights have no price). A 409 is a clash (another stay, a block), a checked-in
   * guest's arrival, a final bill, a channel's stay or a checked-out stay.
   */
  changeBooking: (
    businessId: string,
    bookingId: string,
    body: { roomId?: string; arrival?: string; departure?: string; guestName?: string },
  ) =>
    call<{
      booking: Booking;
      changed: boolean;
      billNeedsReview: boolean;
      billRepriced: BillRepriced | null;
    }>(
      `/businesses/${businessId}/bookings/${bookingId}`,
      { method: 'PATCH', body },
    ),

  /**
   * Cancels one booking, which frees its nights.
   *
   * Safe to repeat: a booking already cancelled answers with
   * `alreadyCancelled: true`. A 409 is a stay that has ended, or one imported
   * from a channel, which is cancelled on that channel instead.
   */
  cancelBooking: (businessId: string, bookingId: string) =>
    call<{ booking: Booking; alreadyCancelled: boolean }>(
      `/businesses/${businessId}/bookings/${bookingId}/cancel`,
      { method: 'POST' },
    ),

  /** A stay and its check-in record; `checkIn` is null until the guest arrives. */
  checkIn: (businessId: string, bookingId: string) =>
    call<{ booking: Booking; checkIn: CheckInRecord | null; today: string }>(
      `/businesses/${businessId}/bookings/${bookingId}/check-in`,
    ),

  /**
   * Checks the guest in, or corrects the record. Safe to repeat: a second
   * save corrects and answers `firstCheckIn: false`. A 400 carries
   * `detail.errors`, one sentence per field; a 409 is a stay outside its days
   * or a cancelled booking.
   */
  saveCheckIn: (businessId: string, bookingId: string, body: CheckInForm) =>
    call<{ booking: Booking; checkIn: CheckInRecord; firstCheckIn: boolean }>(
      `/businesses/${businessId}/bookings/${bookingId}/check-in`,
      { method: 'PUT', body },
    ),

  /** A stay, its bill, and its check-out (null until the guest leaves). */
  checkOutStatus: (businessId: string, bookingId: string) =>
    call<{ booking: Booking; checkOut: CheckOutRecord | null; bill: Bill; today: string }>(
      `/businesses/${businessId}/bookings/${bookingId}/check-out`,
    ),

  /**
   * Checks the guest out and finalises the bill with it. Safe to repeat: a
   * stay already checked out answers `alreadyCheckedOut: true`.
   *
   * `expectedDue` is the balance on screen, in cents: if the bill changed
   * since, the API answers 409 rather than settle a figure nobody saw. A
   * balance left owing needs `balanceNote` (a 400 on that field otherwise).
   */
  checkOut: (
    businessId: string,
    bookingId: string,
    body: { balanceNote?: string | null; expectedDue: number | null },
  ) =>
    call<{ booking: Booking; checkOut: CheckOutRecord; bill: Bill; alreadyCheckedOut: boolean }>(
      `/businesses/${businessId}/bookings/${bookingId}/check-out`,
      { method: 'POST', body },
    ),

  /** Undoes a check-out pressed by mistake. The bill stays final. Safe to repeat. */
  undoCheckOut: (businessId: string, bookingId: string) =>
    call<{ booking: Booking; undone: boolean }>(
      `/businesses/${businessId}/bookings/${bookingId}/check-out`,
      { method: 'DELETE' },
    ),

  menu: (businessId: string) => call<{ items: MenuItem[] }>(`/businesses/${businessId}/menu`),

  /** Owner only. A 400 carries `detail.errors` per field. */
  addMenuItem: (
    businessId: string,
    body: { section: MenuSection; name: string; description?: string | null; price?: string },
  ) => call<{ item: MenuItem }>(`/businesses/${businessId}/menu`, { method: 'POST', body }),

  /** Owner only. Rename, reprice, retire (`active: false`) or restore. */
  updateMenuItem: (
    businessId: string,
    itemId: string,
    body: { name?: string; description?: string | null; price?: string; active?: boolean },
  ) =>
    call<{ item: MenuItem }>(`/businesses/${businessId}/menu/${itemId}`, { method: 'PATCH', body }),

  exchangeRate: (businessId: string) =>
    call<{ rate: RateView }>(`/businesses/${businessId}/exchange-rate`),

  refreshExchangeRate: (businessId: string) =>
    call<{ rate: RateView; refreshed: boolean; problem: string | null }>(
      `/businesses/${businessId}/exchange-rate/refresh`,
      { method: 'POST' },
    ),

  setHouseRate: (businessId: string, rate: string) =>
    call<{ rate: RateView }>(`/businesses/${businessId}/exchange-rate/house`, {
      method: 'PUT',
      body: { rate },
    }),

  clearHouseRate: (businessId: string) =>
    call<{ rate: RateView }>(`/businesses/${businessId}/exchange-rate/house`, { method: 'DELETE' }),

  /** Owner and Reception. Latest cancellation first; `q` a name or confirmation number. */
  cancelledStays: (businessId: string, options: { q?: string; cursor?: string | null } = {}) => {
    const query = new URLSearchParams();
    if (options.q) query.set('q', options.q);
    if (options.cursor) query.set('cursor', options.cursor);
    const suffix = query.size ? `?${query}` : '';
    return call<CancelledList>(`/businesses/${businessId}/bookings/cancelled${suffix}`);
  },

  /** Owner only. Newest first; filter by `kind` and by the `person` who did it. */
  activity: (
    businessId: string,
    options: { kind?: ActivityKind | null; person?: string | null; cursor?: string | null } = {},
  ) => {
    const query = new URLSearchParams();
    if (options.kind) query.set('kind', options.kind);
    if (options.person) query.set('person', options.person);
    if (options.cursor) query.set('cursor', options.cursor);
    const suffix = query.size ? `?${query}` : '';
    return call<ActivityPage>(`/businesses/${businessId}/activity${suffix}`);
  },

  /** Owner only. `month` is "2026-12"; absent is this month on the villa's calendar. */
  report: (businessId: string, month?: string) =>
    call<MonthReport>(
      `/businesses/${businessId}/reports${month ? `?month=${encodeURIComponent(month)}` : ''}`,
    ),

  /** Every room, whether it is ready, and what today means for it. No guest names. */
  housekeeping: (businessId: string) =>
    call<{ board: HousekeepingBoard }>(`/businesses/${businessId}/housekeeping`),

  /**
   * Moves a room along or changes its note. With `from`, a 409 when the room
   * is no longer in that state, naming who changed it.
   */
  tidyRoom: (
    businessId: string,
    roomId: string,
    body: { status?: HousekeepingStatus; from?: HousekeepingStatus; note?: string | null },
  ) =>
    call<{ board: HousekeepingBoard; changed: boolean }>(
      `/businesses/${businessId}/housekeeping/rooms/${roomId}`,
      { method: 'PATCH', body },
    ),

  /** Each room's usual nightly price, the currency, and the seasons. */
  roomPrices: (businessId: string) =>
    call<{ prices: RoomPrices }>(`/businesses/${businessId}/room-prices`),

  /**
   * Owner only. Prices are typed amounts ("25000", "180.50"); "" or null
   * clears one. A 400 carries `detail.errors['room:<id>']` per room.
   */
  setRoomPrices: (
    businessId: string,
    body: { currency?: Currency; rooms: { roomId: string; nightlyRate: string | null }[] },
  ) =>
    call<{ prices: RoomPrices }>(`/businesses/${businessId}/room-prices`, {
      method: 'PUT',
      body,
    }),

  /** Owner only. `end` is the first night after the season. 409 over another season. */
  createRateSeason: (
    businessId: string,
    body: { name: string; start: string; end: string; rates: { roomId: string; amount: string }[] },
  ) =>
    call<{ season: RateSeason; prices: RoomPrices }>(
      `/businesses/${businessId}/room-prices/seasons`,
      { method: 'POST', body },
    ),

  updateRateSeason: (
    businessId: string,
    seasonId: string,
    body: { name: string; start: string; end: string; rates: { roomId: string; amount: string }[] },
  ) =>
    call<{ season: RateSeason; prices: RoomPrices }>(
      `/businesses/${businessId}/room-prices/seasons/${seasonId}`,
      { method: 'PUT', body },
    ),

  removeRateSeason: (businessId: string, seasonId: string) =>
    call<{ prices: RoomPrices }>(`/businesses/${businessId}/room-prices/seasons/${seasonId}`, {
      method: 'DELETE',
    }),

  /** One room and one stay, priced night by night. */
  priceQuote: (businessId: string, roomId: string, arrival: string, departure: string) =>
    call<{ quote: StayQuote }>(
      `/businesses/${businessId}/room-prices/quote?roomId=${encodeURIComponent(roomId)}` +
        `&arrival=${encodeURIComponent(arrival)}&departure=${encodeURIComponent(departure)}`,
    ),

  bill: (businessId: string, bookingId: string) =>
    call<{ bill: Bill }>(`/businesses/${businessId}/bookings/${bookingId}/bill`),

  setBillRoom: (
    businessId: string,
    bookingId: string,
    body:
      | { amount?: string | null; currency?: Currency; collectedBy?: PaymentCollector }
      | { usePrices: true },
  ) =>
    call<{ bill: Bill }>(`/businesses/${businessId}/bookings/${bookingId}/bill/room`, {
      method: 'PUT',
      body,
    }),

  /** A dish (`menuItemId`) or a typed charge. `requestKey` makes a retry add once. */
  addBillLine: (
    businessId: string,
    bookingId: string,
    body:
      | { menuItemId: string; quantity: number; requestKey: string }
      | { description: string; unitPrice: string; quantity: number; requestKey: string },
  ) =>
    call<{ bill: Bill; duplicate: boolean }>(
      `/businesses/${businessId}/bookings/${bookingId}/bill/lines`,
      { method: 'POST', body },
    ),

  removeBillLine: (businessId: string, bookingId: string, lineId: string) =>
    call<{ bill: Bill }>(`/businesses/${businessId}/bookings/${bookingId}/bill/lines/${lineId}`, {
      method: 'DELETE',
    }),

  addPayment: (
    businessId: string,
    bookingId: string,
    body: { amount: string; method: PaymentMethod; note?: string | null; requestKey: string },
  ) =>
    call<{ bill: Bill; duplicate: boolean }>(
      `/businesses/${businessId}/bookings/${bookingId}/bill/payments`,
      { method: 'POST', body },
    ),

  removePayment: (businessId: string, bookingId: string, paymentId: string) =>
    call<{ bill: Bill }>(
      `/businesses/${businessId}/bookings/${bookingId}/bill/payments/${paymentId}`,
      { method: 'DELETE' },
    ),

  finalizeBill: (businessId: string, bookingId: string) =>
    call<{ bill: Bill; alreadyFinal: boolean }>(
      `/businesses/${businessId}/bookings/${bookingId}/bill/finalize`,
      { method: 'POST' },
    ),

  /** Owner only. */
  reopenBill: (businessId: string, bookingId: string) =>
    call<{ bill: Bill }>(`/businesses/${businessId}/bookings/${bookingId}/bill/reopen`, {
      method: 'POST',
    }),

  /** No session needed: the token is the access. */
  publicBill: (token: string) =>
    call<{ bill: PublicBill }>(`/public/bills/${encodeURIComponent(token)}`),

  /** The villa's wording for each WhatsApp message. Everyone may read it. */
  messageTemplates: (businessId: string) =>
    call<{ villa: string; placeholders: string[]; templates: MessageTemplate[] }>(
      `/businesses/${businessId}/message-templates`,
    ),

  /** Owner only. A 400 carries `detail.errors.body`. */
  saveMessageTemplate: (businessId: string, kind: MessageKind, body: string) =>
    call<{ template: MessageTemplate }>(`/businesses/${businessId}/message-templates/${kind}`, {
      method: 'PUT',
      body: { body },
    }),

  /** Owner only. Back to the standard wording; safe to repeat. */
  resetMessageTemplate: (businessId: string, kind: MessageKind) =>
    call<{ template: MessageTemplate }>(`/businesses/${businessId}/message-templates/${kind}`, {
      method: 'DELETE',
    }),

  guestMessages: (businessId: string, bookingId: string) =>
    call<{ messages: GuestMessage[] }>(`/businesses/${businessId}/bookings/${bookingId}/messages`),

  /**
   * Notes a message opened in WhatsApp. Sent with `keepalive`, so it still
   * arrives when the browser hands the tab over to the WhatsApp app.
   */
  recordGuestMessage: (businessId: string, bookingId: string, kind: MessageKind) =>
    call<{ message: GuestMessage; messages: GuestMessage[] }>(
      `/businesses/${businessId}/bookings/${bookingId}/messages`,
      { method: 'POST', body: { kind }, keepalive: true },
    ),

  /** Sets or clears (`null`) the guest's number. A 400 carries `detail.errors.guestPhone`. */
  setGuestPhone: (businessId: string, bookingId: string, guestPhone: string | null) =>
    call<{ booking: Booking }>(`/businesses/${businessId}/bookings/${bookingId}/guest-phone`, {
      method: 'PUT',
      body: { guestPhone },
    }),

  /**
   * A room's channel calendars. Owner only: `exportUrl` is a secret address
   * that opens the room's calendar to anyone who has it.
   */
  roomChannels: (businessId: string, roomId: string) =>
    call<{ room: { id: string; name: string }; exportUrl: string; feeds: ChannelFeed[] }>(
      `/businesses/${businessId}/rooms/${roomId}/channels`,
    ),

  /**
   * Adds a channel's iCal address to a room and reads it at once. The feed
   * comes back even when that read failed, with `lastError` saying why.
   */
  addRoomChannel: (businessId: string, roomId: string, body: { channel: Channel; url: string }) =>
    call<{ feed: ChannelFeed }>(`/businesses/${businessId}/rooms/${roomId}/channels`, {
      method: 'POST',
      body,
    }),

  syncRoomChannel: (businessId: string, roomId: string, feedId: string) =>
    call<{
      feed: ChannelFeed;
      outcome: { ok: boolean; added: number; moved: number; withdrawn: number; conflicts: number };
    }>(`/businesses/${businessId}/rooms/${roomId}/channels/${feedId}/sync`, { method: 'POST' }),

  /** Stops reading a calendar; its stays still to come are cancelled here. */
  removeRoomChannel: (businessId: string, roomId: string, feedId: string) =>
    call<{ removed: true; cancelledStays: number }>(
      `/businesses/${businessId}/rooms/${roomId}/channels/${feedId}`,
      { method: 'DELETE' },
    ),

  team: (businessId: string) =>
    call<{ members: TeamMember[]; pendingInvitations: PendingInvitation[] }>(
      `/businesses/${businessId}/team`,
    ),

  invite: (businessId: string, email: string, role: InvitableRole = 'RECEPTION') =>
    call<{ invitation: { invitationId: string; email: string; expiresAt: string } }>(
      `/businesses/${businessId}/team/invitations`,
      { method: 'POST', body: { email, role } },
    ),

  resendInvite: (businessId: string, invitationId: string) =>
    call<{ invitation: { invitationId: string } }>(
      `/businesses/${businessId}/team/invitations/${invitationId}/resend`,
      { method: 'POST' },
    ),

  cancelInvite: (businessId: string, invitationId: string) =>
    call<null>(`/businesses/${businessId}/team/invitations/${invitationId}`, { method: 'DELETE' }),

  removeMember: (businessId: string, userId: string) =>
    call<null>(`/businesses/${businessId}/team/members/${userId}`, { method: 'DELETE' }),

  previewInvitation: (token: string) =>
    call<
      | { valid: true; email: string; role: MembershipRole; businessName: string }
      | { valid: false; reason: string }
    >(`/invitations/preview?token=${encodeURIComponent(token)}`),

  acceptInvitation: (token: string) =>
    call<{ status: string; businessId: string; businessName: string; role: MembershipRole }>(
      '/invitations/accept',
      { method: 'POST', body: { token } },
    ),

  platformBusinesses: () =>
    call<{
      businesses: {
        id: string;
        displayName: string;
        slug: string;
        type: BusinessType;
        status: BusinessStatus;
        createdAt: string;
        memberCount: number;
        invitationCount: number;
      }[];
    }>('/platform/businesses'),

  setBusinessStatus: (businessId: string, status: BusinessStatus) =>
    call<{ id: string; status: BusinessStatus }>(`/platform/businesses/${businessId}/status`, {
      method: 'POST',
      body: { status },
    }),
};
