'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { Wordmark } from './brand';
import { RoleBadge, Spinner } from './ui';
import { InstallApp, OfflineBar } from './pwa';
import {
  api,
  logoUrl,
  type BusinessProfile,
  type BusinessType,
  type Me,
  type MembershipRole,
} from '@/lib/api';

/**
 * The chrome every signed-in workspace screen shares.
 *
 * Two bands, each with one job. A deep lagoon sidebar carries the brand and
 * the places you can go; a white top bar carries the business you are working
 * for and the account you are signed in as. The canvas between them is warm
 * sand and stays quiet, because the person reading it is mid-shift.
 *
 * On a phone the sidebar becomes a drawer behind a labelled menu button, and
 * the top bar collapses into the same header as that button. Nothing appears
 * in both bands: the business is named once, the signed-in identity once, and
 * the role only inside the account menu.
 *
 * Nothing here is authorization. The navigation hides what a role cannot use
 * so nobody is offered a dead end, and the API refuses the request either way.
 */

export type WorkspaceBusiness = BusinessProfile;

export type Workspace = {
  businessId: string;
  business: WorkspaceBusiness;
  /** The caller's role in this business, as the API resolved it this request. */
  role: MembershipRole;
  me: Me;
  /** Folds a saved business (new name, new logo) into the whole workspace. */
  setBusiness: (business: WorkspaceBusiness) => void;
};

const WorkspaceContext = createContext<Workspace | null>(null);

/** The business and role the surrounding layout has already resolved. */
export function useWorkspace(): Workspace {
  const workspace = useContext(WorkspaceContext);

  if (!workspace) {
    throw new Error('useWorkspace must be used inside the workspace layout.');
  }

  return workspace;
}

/**
 * Which roles may manage the team.
 *
 * Written once, so the navigation, the Overview action and any later screen
 * agree with each other and with the API's Owner-only team policy.
 */
export function canManageTeam(role: MembershipRole): boolean {
  return role === 'OWNER';
}

/**
 * Which roles may add a room.
 *
 * Reception reads the list every shift and is refused the write, which is the
 * API's `manageRooms` rule. This only decides what is worth offering.
 */
export function canManageRooms(role: MembershipRole): boolean {
  return role === 'OWNER';
}

/**
 * Which roles may take a booking.
 *
 * Both of them: taking a booking is Reception's job, and an owner working
 * alone does it too. This exists so the one place that decides is here rather
 * than spread through the screen, and it mirrors the API's `createBooking`.
 */
export function canManageBookings(role: MembershipRole): boolean {
  return role === 'OWNER' || role === 'RECEPTION';
}

/**
 * Whether this workspace has rooms at all.
 *
 * A restaurant has tables and covers, not rooms, so a restaurant workspace is
 * never offered the section: the menu holding something that answers 404
 * would teach the person on shift to distrust it. The API refuses rooms on a
 * restaurant property either way.
 */
export function hasRooms(type: BusinessType): boolean {
  return type === 'VILLA';
}

export function businessTypeLabel(type: BusinessType): string {
  return type === 'VILLA' ? 'Villa' : 'Restaurant';
}

export function roleLabel(role: MembershipRole): string {
  return { OWNER: 'Owner', RECEPTION: 'Reception', HOUSEKEEPING: 'Housekeeping' }[role];
}

/**
 * Whether a role works the desk: bookings, guests, bills. Housekeeping does
 * not, and the API refuses it all of that (`viewBookings`); its workspace is
 * the housekeeping board.
 */
export function worksTheDesk(role: MembershipRole): boolean {
  return role === 'OWNER' || role === 'RECEPTION';
}

/** Ends the session, from the chrome or from an access-denied screen. */
export function useSignOut(): () => Promise<void> {
  const router = useRouter();

  return useCallback(async () => {
    await api.signOut();
    router.replace('/');
  }, [router]);
}

/** Closes a disclosure when the next pointer press lands outside it. */
function useDismissOnOutsidePress(
  open: boolean,
  close: () => void,
  wrapper: { current: HTMLElement | null },
) {
  useEffect(() => {
    if (!open) return;

    function onPointerDown(event: PointerEvent) {
      if (!wrapper.current?.contains(event.target as Node)) close();
    }

    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open, close, wrapper]);
}

type NavGroup = 'desk' | 'property' | 'admin';

type NavItem = {
  href: string;
  label: string;
  icon:
    | 'overview'
    | 'calendar'
    | 'bookings'
    | 'rooms'
    | 'prices'
    | 'housekeeping'
    | 'messages'
    | 'menu'
    | 'team'
    | 'reports'
    | 'activity'
    | 'settings';
  group: NavGroup;
};

/** The sidebar's groups, in order: the shift's work, then setup, then people. */
const NAV_GROUPS: { group: NavGroup; label: string }[] = [
  { group: 'desk', label: 'Desk' },
  { group: 'property', label: 'Property' },
  { group: 'admin', label: 'Admin' },
];

/**
 * The navigation for one business and one role.
 *
 * Naming a section that cannot be opened teaches the person on shift to
 * distrust the menu, so the menu only ever holds what works. Bookings and
 * Rooms both appear for a villa workspace and for both roles - Reception
 * takes bookings, and reads the rooms even though only an Owner may add to
 * them - and a restaurant workspace sees neither.
 *
 * Bookings comes before Rooms because it is the work of the shift, while the
 * rooms are set up once.
 *
 * The first row is named after what it actually shows. In a villa that is the
 * front desk — today's arrivals and departures — and the menu says so, rather
 * than sending somebody to "Overview" and showing them a shift. A restaurant
 * has no arrivals yet, so there it is still the plain overview.
 */
function navigationFor(
  businessId: string,
  business: WorkspaceBusiness,
  role: MembershipRole,
): NavItem[] {
  const base = `/app/${businessId}`;

  // Housekeeping has one screen, and the menu holds only that.
  if (!worksTheDesk(role)) {
    return hasRooms(business.type)
      ? [{ href: `${base}/housekeeping`, label: 'Housekeeping', icon: 'housekeeping', group: 'desk' }]
      : [];
  }

  const items: NavItem[] = [
    {
      href: base,
      label: hasRooms(business.type) ? 'Front desk' : 'Overview',
      icon: 'overview',
      group: 'desk',
    },
  ];

  if (hasRooms(business.type)) {
    items.push({ href: `${base}/calendar`, label: 'Calendar', icon: 'calendar', group: 'desk' });
    items.push({ href: `${base}/bookings`, label: 'Bookings', icon: 'bookings', group: 'desk' });
    items.push({ href: `${base}/housekeeping`, label: 'Housekeeping', icon: 'housekeeping', group: 'desk' });
    items.push({ href: `${base}/messages`, label: 'Messages', icon: 'messages', group: 'desk' });
    items.push({ href: `${base}/rooms`, label: 'Rooms', icon: 'rooms', group: 'property' });
    items.push({ href: `${base}/prices`, label: 'Room prices', icon: 'prices', group: 'property' });
    items.push({ href: `${base}/menu`, label: 'Menu & rates', icon: 'menu', group: 'property' });
  }

  if (canManageTeam(role)) {
    if (hasRooms(business.type)) {
      items.push({ href: `${base}/reports`, label: 'Reports', icon: 'reports', group: 'admin' });
    }
    items.push({ href: `${base}/activity`, label: 'Activity', icon: 'activity', group: 'admin' });
    items.push({ href: `/app/${businessId}/team`, label: 'Team', icon: 'team', group: 'admin' });
    items.push({
      href: `/app/${businessId}/settings`,
      label: 'Settings',
      icon: 'settings',
      group: 'admin',
    });
  }

  return items;
}

function NavIcon({ icon }: { icon: NavItem['icon'] | 'platform' }) {
  return (
    <svg
      viewBox="0 0 20 20"
      aria-hidden="true"
      className="size-[1.125rem] shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {icon === 'overview' && (
        <>
          <path d="M3.5 8.2 10 3l6.5 5.2" />
          <path d="M5 7.8v8.7h10V7.8" />
          <path d="M8.3 16.5v-4.2h3.4v4.2" />
        </>
      )}
      {icon === 'calendar' && (
        <>
          <path d="M3 5.2h14M3 10h14M3 14.8h14" opacity="0.35" />
          <rect x="5.6" y="3.6" width="6.4" height="3.2" rx="1.2" />
          <rect x="8.4" y="8.4" width="7.4" height="3.2" rx="1.2" />
          <rect x="3.6" y="13.2" width="5.6" height="3.2" rx="1.2" />
        </>
      )}
      {icon === 'bookings' && (
        <>
          <rect x="3.2" y="4.6" width="13.6" height="12.2" rx="2" />
          <path d="M3.2 8.4h13.6" />
          <path d="M7 3.2v2.6M13 3.2v2.6" />
          <path d="M6.9 11.6h2.3M6.9 14.2h5.2" />
        </>
      )}
      {icon === 'rooms' && (
        <>
          <path d="M3.4 16.6V5.1l8-1.7v13.2" />
          <path d="M11.4 7.1h5.2v9.5" />
          <path d="M2.3 16.6h15.4" />
          <path d="M8.1 10.2h.01" />
        </>
      )}
      {icon === 'prices' && (
        <>
          <path d="M10.6 2.9h5.5a1 1 0 0 1 1 1v5.5l-7.6 7.6a1.4 1.4 0 0 1-2 0l-4.5-4.5a1.4 1.4 0 0 1 0-2z" />
          <path d="M13.6 6.4h.01" />
        </>
      )}
      {icon === 'housekeeping' && (
        <>
          <path d="M11.4 3.2 9 9.4" />
          <path d="M6.2 9.4h5.6l1.6 7.4H4.6z" />
          <path d="M7.6 12.6l-.5 4.2M10.4 12.6l.3 4.2" />
          <path d="M15.2 4.6l.5 1.3 1.3.5-1.3.5-.5 1.3-.5-1.3-1.3-.5 1.3-.5z" />
        </>
      )}
      {icon === 'activity' && (
        <>
          <circle cx="10" cy="10" r="7" />
          <path d="M10 6v4.2l2.8 1.7" />
        </>
      )}
      {icon === 'reports' && (
        <>
          <path d="M3.5 16.5h13" />
          <path d="M5.5 13.5v-3M9 13.5V6.5M12.5 13.5v-5M16 13.5V4" />
        </>
      )}
      {icon === 'messages' && (
        <>
          <path d="M10 3.2c3.9 0 7 2.8 7 6.3s-3.1 6.3-7 6.3c-.9 0-1.8-.1-2.6-.4L3.6 16.8l1.2-3.3C3.7 12.4 3 11 3 9.5c0-3.5 3.1-6.3 7-6.3z" />
          <path d="M7.2 9.6h.01M10 9.6h.01M12.8 9.6h.01" />
        </>
      )}
      {icon === 'settings' && (
        <>
          <circle cx="10" cy="10" r="2.4" />
          <path d="M10 2.8v2M10 15.2v2M2.8 10h2M15.2 10h2M4.9 4.9l1.4 1.4M13.7 13.7l1.4 1.4M4.9 15.1l1.4-1.4M13.7 6.3l1.4-1.4" />
        </>
      )}
      {icon === 'menu' && (
        <>
          <path d="M5 3v5.2a2 2 0 0 0 2 2V17M9 3v5.2a2 2 0 0 1-2 2M7 3v4" />
          <path d="M14.5 17V3c-1.9 1-3 3.3-3 6v2.5h3" />
        </>
      )}
      {icon === 'team' && (
        <>
          <circle cx="7.6" cy="7.2" r="2.7" />
          <path d="M2.8 16.4c0-2.5 2.1-4.3 4.8-4.3s4.8 1.8 4.8 4.3" />
          <path d="M13.4 5.1a2.6 2.6 0 0 1 0 5" />
          <path d="M14.6 12.4c1.7.5 2.8 1.9 2.8 4" />
        </>
      )}
      {icon === 'platform' && (
        <>
          <path d="M3.2 7.4 10 3.4l6.8 4-6.8 4z" />
          <path d="M3.2 12.3 10 16.3l6.8-4" />
        </>
      )}
    </svg>
  );
}

/**
 * A navigation row on the lagoon sidebar.
 *
 * The selected row is a distinctly lighter panel with ivory type and an
 * apricot bar on its leading edge, so it is found by shape as well as by
 * tone — a glance in sunlight, or a screen whose colours are washed out, both
 * still land on it. Hover is the same panel at half the strength, which keeps
 * the two states from reading alike, and focus is the ivory ring.
 */
function navLinkClass(active: boolean): string {
  const base =
    'relative flex min-h-11 items-center gap-3 rounded-lg px-3 text-[0.9375rem] no-underline transition-colors focus-ring-on-dark';

  return active
    ? `${base} bg-white/[0.09] font-semibold text-sand [&_svg]:text-apricot`
    : `${base} font-medium text-sand/70 hover:bg-white/[0.05] hover:text-sand [&_svg]:text-sand/50 hover:[&_svg]:text-sand/80`;
}

/** The apricot dot that marks the screen you are on, at the row's far end. */
function ActiveDot() {
  return <span aria-hidden="true" className="ml-auto size-1.5 shrink-0 rounded-full bg-apricot" />;
}

function NavLinks({
  items,
  pathname,
  onNavigate,
}: {
  items: NavItem[];
  pathname: string;
  onNavigate?: () => void;
}) {
  // A workspace with one group shows no group labels: a heading over the
  // only list there is says nothing.
  const groups = NAV_GROUPS.map((entry) => ({
    ...entry,
    items: items.filter((item) => item.group === entry.group),
  })).filter((entry) => entry.items.length > 0);
  const labelled = groups.length > 1;

  return (
    <nav aria-label="Workspace" className="flex flex-col gap-5">
      {groups.map((entry) => (
        <div key={entry.group} className="flex flex-col gap-0.5">
          {labelled && (
            <p className="px-3 pb-1.5 text-[0.6875rem] font-semibold tracking-[0.14em] text-sand/40 uppercase">
              {entry.label}
            </p>
          )}
          {entry.items.map((item) => {
            // Exact match: the front desk must not light up while Team is open.
            const active = pathname === item.href;

            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? 'page' : undefined}
                onClick={onNavigate}
                className={navLinkClass(active)}
              >
                <NavIcon icon={item.icon} />
                <span className="min-w-0 truncate">{item.label}</span>
                {active && <ActiveDot />}
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );
}

/**
 * Platform administration, for a Super Admin.
 *
 * Kept out of the account menu and in a labelled group of its own: it is not
 * part of this business, and a Super Admin who opens it is leaving the
 * customer workspace rather than changing something about their own account.
 */
function PlatformLink({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <div className="flex flex-col gap-0.5">
      <p className="px-3 pb-1.5 text-[0.6875rem] font-semibold tracking-[0.14em] text-sand/40 uppercase">
        Platform
      </p>
      <Link href="/platform" onClick={onNavigate} className={navLinkClass(false)}>
        <NavIcon icon="platform" />
        Businesses
      </Link>
    </div>
  );
}

/**
 * The contents of the lagoon panel: the brand, then where you can go.
 *
 * The desktop sidebar and the phone drawer render this same block, so the
 * navigation a person learns at one width is the navigation they get at the
 * other.
 */
function WorkspaceNav({
  items,
  pathname,
  me,
  onNavigate,
}: {
  items: NavItem[];
  pathname: string;
  me: Me;
  onNavigate?: () => void;
}) {
  return (
    <>
      <div className="flex flex-col gap-5 px-3 pt-5">
        <NavLinks items={items} pathname={pathname} onNavigate={onNavigate} />
        {me.user.isSuperAdmin && <PlatformLink onNavigate={onNavigate} />}
      </div>

      <div className="mt-auto flex flex-col gap-2 px-3 pt-6 pb-4">
        <InstallApp />
        <DeskClock />
      </div>
    </>
  );
}

/**
 * Today's date and the time, at the foot of the sidebar: what the desk
 * glances at most, after the guest's name. Shown once mounted, so the server
 * and the browser never disagree about the minute.
 */
function DeskClock() {
  const [now, setNow] = useState<Date | null>(null);

  useEffect(() => {
    const tick = () => setNow(new Date());
    const first = window.setTimeout(tick, 0);
    const timer = window.setInterval(tick, 30_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, []);

  return (
    <div className="flex min-h-14 items-center gap-3 rounded-xl border border-white/[0.08] px-3.5 py-2.5">
      <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-apricot/80" />
      {now ? (
        <p className="min-w-0 leading-tight">
          <span className="block text-sm font-semibold text-sand tabular-nums">
            {new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }).format(now)}
          </span>
          <span className="block truncate text-xs text-sand/55">
            {new Intl.DateTimeFormat('en-GB', {
              weekday: 'long',
              day: 'numeric',
              month: 'long',
            }).format(now)}
          </span>
        </p>
      ) : (
        <span className="h-8" />
      )}
    </div>
  );
}

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);

  if (parts.length === 0) return '·';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();

  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/**
 * The account control: identity, role and the way out.
 *
 * It sits on the right of the top bar at every width, which is the one place
 * the signed-in person is named. On a phone the button shrinks to the avatar
 * alone so it still clears a 44px target at 360px, and the name moves into the
 * panel — it is said once either way.
 *
 * A disclosure rather than a menu widget: the panel holds two lines of text, a
 * badge and a single action, so arrow-key menu semantics would promise
 * navigation that is not there. Escape closes it and hands focus back.
 */
function AccountMenu({
  me,
  role,
  compact = false,
}: {
  me: Me;
  role: MembershipRole;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const button = useRef<HTMLButtonElement>(null);
  const wrapper = useRef<HTMLDivElement>(null);
  const signOut = useSignOut();

  const close = useCallback(() => setOpen(false), []);
  useDismissOnOutsidePress(open, close, wrapper);

  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Escape' || !open) return;

    event.stopPropagation();
    setOpen(false);
    button.current?.focus();
  }

  return (
    <div ref={wrapper} className="relative shrink-0" onKeyDown={onKeyDown}>
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
        className={`flex min-h-11 items-center gap-2 rounded-xl text-left transition-colors hover:bg-sand-soft focus-ring ${
          compact ? 'size-11 justify-center' : 'min-w-11 px-2 py-1.5'
        }`}
      >
        {compact && <span className="sr-only">Account</span>}
        <span
          aria-hidden="true"
          className="grid size-8 shrink-0 place-items-center rounded-full bg-lagoon/10 text-[0.6875rem] font-semibold text-lagoon"
        >
          {initialsOf(me.user.name)}
        </span>
        {!compact && (
          <span className="hidden max-w-[9rem] truncate text-sm font-medium text-ink lg:block">
            {me.user.name}
          </span>
        )}
        <svg
          viewBox="0 0 16 16"
          aria-hidden="true"
          className={`size-4 shrink-0 text-ink-soft transition-transform ${
            open ? 'rotate-180' : ''
          } ${compact ? 'hidden' : ''}`}
          fill="none"
          stroke="currentColor"
          strokeWidth={1.6}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M4 6l4 4 4-4" />
        </svg>
      </button>

      <div
        id={panelId}
        className={
          open
            ? 'absolute top-full right-0 z-40 mt-2 w-[min(17rem,calc(100vw-2rem))] rounded-xl border border-sand-deep bg-porcelain p-3.5 shadow-[0_10px_28px_rgba(21,41,44,0.16)]'
            : 'hidden'
        }
      >
        <p className="text-sm font-medium text-ink break-anywhere">{me.user.name}</p>
        <p className="mt-0.5 text-xs leading-relaxed text-ink-soft break-anywhere">
          {me.user.email}
        </p>
        <div className="mt-2.5">
          <RoleBadge role={role} />
        </div>
        <div className="mt-3 border-t border-sand-deep pt-2">
          <button
            type="button"
            onClick={signOut}
            className="flex min-h-11 w-full items-center rounded-lg px-2 text-left text-sm font-medium text-ink transition-colors hover:bg-sand-soft focus-ring"
          >
            Sign out
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * The active property, on the left of the top bar.
 *
 * This is the only place the business is named, so Overview and Team do not
 * repeat it. It is a control only when there is somewhere to switch to: an
 * account with one membership gets plain text, because a button that opens a
 * list of one teaches people that the chevron means nothing.
 */
function PropertyName({
  business,
  me,
  onNavigate,
}: {
  business: WorkspaceBusiness;
  me: Me;
  onNavigate?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const wrapper = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  const others = me.memberships.filter((membership) => membership.businessId !== business.id);
  const switchable = others.length > 0;

  const close = useCallback(() => setOpen(false), []);
  useDismissOnOutsidePress(open, close, wrapper);

  // Property names run long. The name truncates rather than pushing the
  // account control off a 360px screen, and the whole name is on hover and in
  // the accessible name of the control.
  const identity = (
    <>
      <BusinessMark business={business} />
      <span className="truncate text-[0.9375rem] font-semibold text-ink">
        {business.displayName}
      </span>
      <span className="hidden shrink-0 border-l border-sand-deep pl-2.5 text-xs text-ink-soft sm:block">
        {businessTypeLabel(business.type)}
      </span>
    </>
  );

  if (!switchable) {
    return (
      <p title={business.displayName} className="flex min-w-0 items-center gap-2.5 overflow-hidden">
        {identity}
      </p>
    );
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Escape' || !open) return;
    event.stopPropagation();
    setOpen(false);
    button.current?.focus();
  }

  return (
    <div ref={wrapper} className="relative min-w-0" onKeyDown={onKeyDown}>
      <button
        ref={button}
        type="button"
        title={business.displayName}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
        className="flex min-h-11 w-full min-w-0 items-center gap-2.5 overflow-hidden rounded-xl px-2 text-left transition-colors hover:bg-sand-soft focus-ring"
      >
        {identity}
        <svg
          viewBox="0 0 16 16"
          aria-hidden="true"
          className="size-4 shrink-0 text-ink-soft"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.6}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M5 6.5 8 3.5l3 3M5 9.5l3 3 3-3" />
        </svg>
      </button>

      <div
        id={panelId}
        className={
          open
            ? 'absolute top-full left-0 z-40 mt-1.5 flex w-[min(20rem,calc(100vw-2rem))] flex-col rounded-xl border border-sand-deep bg-porcelain p-1.5 shadow-[0_10px_28px_rgba(21,41,44,0.16)]'
            : 'hidden'
        }
      >
        {others.map((membership) => (
          <Link
            key={membership.businessId}
            href={`/app/${membership.businessId}`}
            onClick={() => {
              setOpen(false);
              onNavigate?.();
            }}
            className="flex min-h-11 flex-col justify-center rounded-lg px-3 py-2 no-underline transition-colors hover:bg-sand-soft focus-ring"
          >
            <span className="text-sm font-medium text-ink break-anywhere">
              {membership.business.displayName}
            </span>
            <span className="text-xs text-ink-soft">
              {businessTypeLabel(membership.business.type)} · {roleLabel(membership.role)}
            </span>
          </Link>
        ))}
      </div>
    </div>
  );
}

/** Screens that use the whole canvas beside the sidebar instead of a column. */
const FULL_WIDTH_PATHS = ['', '/calendar', '/rooms', '/team', '/bookings', '/messages', '/menu', '/settings', '/housekeeping', '/reports', '/activity', '/bookings/cancelled'];

/**
 * The villa's own mark beside its name: its logo when it has one, otherwise
 * its initials on a quiet tile, so the top bar looks the same either way.
 */
export function BusinessMark({
  business,
  size = 'sm',
}: {
  business: Pick<WorkspaceBusiness, 'displayName' | 'logo'>;
  size?: 'sm' | 'lg';
}) {
  const box = size === 'lg' ? 'size-16 rounded-2xl' : 'size-8 rounded-lg';
  const [broken, setBroken] = useState<string | null>(null);
  const logo = business.logo;

  if (logo && broken !== logo.key) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- served by the API, already sized
      <img
        src={logoUrl(logo)}
        alt=""
        width={logo.width}
        height={logo.height}
        onError={() => setBroken(logo.key)}
        className={`${box} shrink-0 border border-sand-deep bg-porcelain object-contain p-0.5`}
      />
    );
  }

  return (
    <span
      aria-hidden="true"
      className={`${box} grid shrink-0 place-items-center bg-lagoon/10 font-semibold text-lagoon ${
        size === 'lg' ? 'text-lg' : 'text-[0.6875rem]'
      }`}
    >
      {initialsOf(business.displayName)}
    </span>
  );
}

export function WorkspaceChrome({
  workspace,
  children,
}: {
  workspace: Workspace;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const { business, businessId, role, me } = workspace;
  const items = navigationFor(businessId, business, role);

  // Housekeeping has one screen. Any other address in the workspace - typed,
  // or left in the history - takes them there rather than to a refusal.
  const housekeepingHome = `/app/${businessId}/housekeeping`;
  const offLimits = !worksTheDesk(role) && hasRooms(business.type) && pathname !== housekeepingHome;
  useEffect(() => {
    if (offLimits) router.replace(housekeepingHome);
  }, [offLimits, housekeepingHome, router]);

  // Most screens are prose-shaped and read better in a measured column. A
  // screen whose job is a wide table is not: capping it strands the table's
  // right-hand columns in the middle of the canvas. The front desk (the
  // workspace root, whose two columns are arrivals and departures), Rooms,
  // Team and Bookings are all that shape, so the cap is lifted for them by
  // name rather than for everything.
  const fullWidth = FULL_WIDTH_PATHS.some((segment) => pathname === `/app/${businessId}${segment}`);

  // The drawer remembers which screen it was opened on, so a navigation it
  // did not cause — browser back, or a redirect — closes it by itself rather
  // than hanging open over the new page.
  const [openedAt, setOpenedAt] = useState<string | null>(null);
  const drawerOpen = openedAt === pathname;

  const menuButton = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLDivElement>(null);
  const drawerId = useId();

  /** Closes the drawer and puts the keyboard back where it was. */
  const closeDrawer = useCallback(() => {
    setOpenedAt(null);
    menuButton.current?.focus();
  }, []);

  // While the drawer is over the screen, the page behind it does not scroll,
  // and the keyboard starts inside the drawer rather than behind it.
  useEffect(() => {
    if (!drawerOpen) return;

    drawer.current?.querySelector<HTMLElement>('[data-drawer-first]')?.focus();

    const root = document.documentElement;
    const previous = root.style.overflow;
    root.style.overflow = 'hidden';

    return () => {
      root.style.overflow = previous;
    };
  }, [drawerOpen]);

  /** Escape closes; Tab cycles inside the drawer instead of behind it. */
  function onDrawerKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeDrawer();
      return;
    }

    if (event.key !== 'Tab' || !drawer.current) return;

    const focusable = Array.from(
      drawer.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled])'),
    ).filter((element) => element.offsetParent !== null);

    if (focusable.length === 0) return;

    const first = focusable[0];
    const last = focusable[focusable.length - 1];

    if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    } else if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    }
  }

  return (
    <div className="flex w-full flex-1 flex-col lg:grid lg:grid-cols-[14rem_minmax(0,1fr)] lg:items-start">
      {/* Desktop: the lagoon sidebar. 224px, full height, and it stays put
          while the content beside it scrolls. */}
      <aside className="hidden lg:sticky lg:top-0 lg:flex lg:h-dvh lg:flex-col lg:overflow-y-auto lg:bg-lagoon-night">
        {/* The same height as the top bar beside it, with the same hairline
            under it, so the brand and the bar read as one band. */}
        <div className="flex h-14 shrink-0 items-center border-b border-white/[0.08] px-6">
          <Wordmark href={`/app/${businessId}`} tone="ivory" />
        </div>

        <WorkspaceNav items={items} pathname={pathname} me={me} />
      </aside>

      {/* The content column: one slim bar, then the screen. */}
      <div className="flex min-w-0 flex-1 flex-col">
        <OfflineBar />
        {/* Phone: the menu button, the property, the account — in that order,
            and all three still fit at 360px. */}
        <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-2 border-b border-sand-deep bg-porcelain px-3 sm:px-4 lg:hidden">
          <button
            ref={menuButton}
            type="button"
            aria-expanded={drawerOpen}
            aria-controls={drawerId}
            onClick={() => (drawerOpen ? closeDrawer() : setOpenedAt(pathname))}
            className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl border border-sand-deep px-2.5 text-sm font-medium text-ink transition-colors hover:bg-sand-soft focus-ring"
          >
            <svg
              viewBox="0 0 20 20"
              aria-hidden="true"
              className="size-[1.125rem]"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.7}
              strokeLinecap="round"
            >
              <path d="M3.5 6h13M3.5 10h13M3.5 14h13" />
            </svg>
            Menu
          </button>

          <div className="min-w-0 flex-1">
            <PropertyName business={business} me={me} />
          </div>

          <AccountMenu me={me} role={role} compact />
        </header>

        {/* Desktop: the white top bar. The business on the left, the account
            on the right, each said exactly once. */}
        <header className="sticky top-0 z-20 hidden h-14 shrink-0 items-center justify-between gap-4 border-b border-sand-deep bg-porcelain px-6 lg:flex">
          <div className="min-w-0">
            <PropertyName business={business} me={me} />
          </div>
          <AccountMenu me={me} role={role} />
        </header>

        <WorkspaceContext.Provider value={workspace}>
          <main
            className={`min-w-0 flex-1 py-7 lg:py-9 ${
              fullWidth ? 'px-4 sm:px-6 lg:px-8' : 'px-5 sm:px-7 lg:px-10'
            }`}
          >
            <div
              className={
                fullWidth
                  ? 'flex w-full min-w-0 flex-col gap-6'
                  : 'mx-auto flex w-full max-w-3xl flex-col gap-6 lg:mx-0 lg:max-w-4xl'
              }
            >
              {offLimits ? <Spinner label="Opening housekeeping…" /> : children}
            </div>
          </main>
        </WorkspaceContext.Provider>
      </div>

      {/* Phone: the same lagoon panel, in a drawer. */}
      <div id={drawerId} className={drawerOpen ? 'fixed inset-0 z-40 lg:hidden' : 'hidden'}>
        <div aria-hidden="true" onClick={closeDrawer} className="absolute inset-0 bg-ink/50" />
        <div
          ref={drawer}
          role="dialog"
          aria-modal="true"
          aria-label="Workspace menu"
          onKeyDown={onDrawerKeyDown}
          className="absolute inset-y-0 left-0 flex w-[min(17.5rem,86vw)] flex-col overflow-y-auto bg-lagoon-night shadow-[0_0_40px_rgba(12,31,29,0.45)]"
        >
          <div className="flex h-14 shrink-0 items-center gap-3 border-b border-white/[0.08] pr-2 pl-6">
            <Wordmark tone="ivory" />
            <button
              type="button"
              data-drawer-first
              onClick={closeDrawer}
              className="-mr-1 ml-auto inline-flex size-11 shrink-0 items-center justify-center rounded-xl text-sand/75 transition-colors hover:bg-white/10 hover:text-sand focus-ring-on-dark"
            >
              <span className="sr-only">Close menu</span>
              <svg
                viewBox="0 0 20 20"
                aria-hidden="true"
                className="size-5"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.7}
                strokeLinecap="round"
              >
                <path d="M5.5 5.5l9 9M14.5 5.5l-9 9" />
              </svg>
            </button>
          </div>

          <WorkspaceNav items={items} pathname={pathname} me={me} onNavigate={closeDrawer} />
        </div>
      </div>
    </div>
  );
}
