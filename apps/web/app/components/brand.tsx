import Link from 'next/link';
import type { ReactNode } from 'react';

/**
 * The SeranDesk identity: the mark, the wordmark, and the composition the
 * account screens share.
 *
 * Everything here is SeranDesk's own. A business puts its name into these
 * screens as content — "Join YARA RETREAT" — and never into the identity, so
 * the next villa or restaurant gets the same product without a rebrand.
 */

/**
 * The mark: a bell seen as an arch, with a calendar ruled across it.
 */
export function SeranDeskMark({ className = 'size-7' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className={className}
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {/* The hangers: a calendar's rings, a bell's mounting. */}
      <path d="M12 4.5v3M20 4.5v3" />
      {/* The arch, flat along the bottom. */}
      <path d="M5.5 25.5V16a10.5 10.5 0 0 1 21 0v9.5z" />
      {/* The calendar rule, and a week of days under it. */}
      <path d="M5.5 18.5h21" />
      <path d="M11 22h.01M16 22h.01M21 22h.01" strokeWidth={2.6} />
      {/* The clapper. */}
      <path d="M16 28.5h.01" strokeWidth={3} />
    </svg>
  );
}

/** The mark and the name, as one lockup. `href` makes it a link home. */
export function Wordmark({
  href,
  tone = 'ink',
  className = '',
}: {
  href?: string;
  tone?: 'ink' | 'ivory';
  className?: string;
}) {
  const colour = tone === 'ivory' ? 'text-sand' : 'text-lagoon';

  const lockup = (
    <>
      <SeranDeskMark className="size-6 shrink-0" />
      <span className="text-[0.9375rem] font-semibold tracking-[0.18em] uppercase">SeranDesk</span>
    </>
  );

  if (!href) {
    return (
      <span className={`inline-flex items-center gap-2.5 ${colour} ${className}`}>{lockup}</span>
    );
  }

  return (
    <Link
      href={href}
      className={`inline-flex items-center gap-2.5 no-underline ${colour} ${
        tone === 'ivory' ? 'focus-ring-on-dark' : 'focus-ring'
      } ${className}`}
    >
      {lockup}
    </Link>
  );
}

/**
 * The bar across the top of every public screen: the wordmark on the left,
 * and at most one action on the right.
 *
 * It is a header, not a panel. The account screens exist to be got through,
 * and half a screen of slogan is half a screen somebody has to scroll past
 * before reaching the field they came to fill in.
 */
export function PublicHeader({ action }: { action?: ReactNode }) {
  return (
    <header className="border-b border-sand-deep">
      <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between gap-4 px-5 sm:px-8">
        <Wordmark href="/" />
        {action}
      </div>
    </header>
  );
}

/**
 * The account screens' composition: the brand header, then one narrow column.
 *
 * The column is 400–440px at every width above a phone, which is as wide as a
 * short form should ever be, and on a phone the first field sits near the top
 * of the screen rather than below a decoration.
 */
export function AuthLayout({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex min-h-full flex-col">
      <PublicHeader action={action} />

      <main className="flex flex-1 justify-center px-5 pt-8 pb-14 sm:px-8 sm:pt-12 lg:pt-16">
        <div className="w-full max-w-[27.5rem]">{children}</div>
      </main>
    </div>
  );
}

/**
 * The heading block every account screen opens with: one line of display
 * type, then one plain sentence. Nothing above it competes for the eye.
 */
export function AuthHeading({ children, hint }: { children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="mb-7">
      <h1 className="font-display text-[1.875rem] leading-[1.15] text-ink break-anywhere sm:text-[2.125rem]">
        {children}
      </h1>
      {hint && <p className="mt-3 text-[0.9375rem] leading-relaxed text-ink-soft">{hint}</p>}
    </div>
  );
}
