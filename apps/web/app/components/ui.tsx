'use client';

import Link from 'next/link';
import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { SeranDeskMark, Wordmark as BrandWordmark } from './brand';

/**
 * Shared interface pieces, in the SeranDesk palette: lagoon for primary
 * actions, warm ivory behind everything, porcelain surfaces, ink text,
 * apricot reserved for what genuinely needs attention.
 *
 * Mobile first throughout: single column, full-width controls, and touch
 * targets of at least 44px on anything that is not a link inside a sentence.
 */

/**
 * `form` keeps a short form from stretching across a desktop monitor; `page`
 * is for screens that carry lists or several cards.
 */
export function Shell({
  children,
  size = 'page',
}: {
  children: ReactNode;
  size?: 'form' | 'page';
}) {
  const width = size === 'form' ? 'max-w-md' : 'max-w-3xl';

  return (
    <main className={`mx-auto flex w-full ${width} flex-col gap-6 px-5 py-10 sm:px-6 sm:py-14`}>
      {children}
    </main>
  );
}

export function Wordmark({ subtitle }: { subtitle?: string }) {
  return (
    <header className="flex flex-col gap-1.5">
      <BrandWordmark href="/" />
      {subtitle && <p className="text-sm text-ink-soft">{subtitle}</p>}
    </header>
  );
}

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <section
      className={`rounded-2xl border border-sand-deep/70 bg-porcelain p-6 shadow-[0_1px_2px_rgba(21,41,44,0.04)] sm:p-8 ${className}`}
    >
      {children}
    </section>
  );
}

export function CardTitle({ children, hint }: { children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="mb-6">
      <h1 className="font-display text-[1.75rem] leading-tight text-ink break-anywhere">
        {children}
      </h1>
      {hint && <p className="mt-2 text-sm leading-relaxed text-ink-soft">{hint}</p>}
    </div>
  );
}

/** Section heading inside a card or panel. */
export function SectionTitle({ children, hint }: { children: ReactNode; hint?: ReactNode }) {
  return (
    <div>
      <h2 className="text-base leading-tight font-semibold text-ink">{children}</h2>
      {hint && <p className="mt-1.5 text-sm text-ink-soft">{hint}</p>}
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Inputs
 * ------------------------------------------------------------------ */

const inputClass = (error: boolean, trailing: boolean) =>
  `w-full min-w-0 rounded-xl border bg-porcelain py-3 pl-3.5 text-base text-ink outline-none transition-colors placeholder:text-ink-soft/55 focus-visible:ring-2 ${
    trailing ? 'pr-12' : 'pr-3.5'
  } ${
    error
      ? 'border-rust focus-visible:border-rust focus-visible:ring-rust/20'
      : 'border-sand-deep focus-visible:border-lagoon focus-visible:ring-lagoon/40'
  }`;

/** The label row, which may carry one quiet action on its right. */
function LabelRow({ id, label, action }: { id?: string; label: string; action?: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <label className="text-sm font-medium text-ink" htmlFor={id}>
        {label}
      </label>
      {action}
    </div>
  );
}

function FieldHint({ id, children }: { id: string; children: ReactNode }) {
  return (
    <span id={id} className="text-xs leading-relaxed text-ink-soft">
      {children}
    </span>
  );
}

/**
 * The error beside a field.
 *
 * `role="alert"` so it is announced the moment it appears, and it carries its
 * own mark rather than relying on the rust colour alone.
 */
function FieldError({ id, children }: { id: string; children: ReactNode }) {
  return (
    <span
      id={id}
      role="alert"
      className="flex items-start gap-1.5 text-xs leading-relaxed font-medium text-rust break-anywhere"
    >
      <svg
        viewBox="0 0 16 16"
        aria-hidden="true"
        className="mt-px size-3.5 shrink-0"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinecap="round"
      >
        <circle cx="8" cy="8" r="6.3" />
        <path d="M8 4.9v3.6M8 11.1h.01" />
      </svg>
      {children}
    </span>
  );
}

/**
 * A labelled input.
 *
 * The label is always visible — an operator checking a half-typed address
 * should not have to clear the field to find out what it wanted. `error`
 * marks the input for assistive technology as well as colouring it, and the
 * message is announced when it appears.
 */
export function Field({
  label,
  labelAction,
  hint,
  error,
  ...props
}: {
  label: string;
  /** One quiet action on the label's right, such as a password reminder. */
  labelAction?: ReactNode;
  hint?: ReactNode;
  error?: string;
  /** React 19 passes `ref` straight through as a prop. */
  ref?: React.Ref<HTMLInputElement>;
} & React.InputHTMLAttributes<HTMLInputElement>) {
  const id = props.id ?? props.name;
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;

  return (
    <div className="flex flex-col gap-1.5">
      <LabelRow id={id} label={label} action={labelAction} />
      <input
        id={id}
        {...props}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        className={inputClass(Boolean(error), false)}
      />
      {hint && hintId && <FieldHint id={hintId}>{hint}</FieldHint>}
      {error && errorId && <FieldError id={errorId}>{error}</FieldError>}
    </div>
  );
}

/**
 * A labelled select, for a choice from a short fixed list.
 *
 * A native `<select>` on purpose: on a phone it opens the platform's own
 * wheel or sheet, which is a far better thing to use one-handed mid-shift
 * than a custom listbox, and it needs no keyboard handling of ours. The
 * chevron is drawn by us because the browser's own differs on every platform,
 * so `appearance-none` turns theirs off and the padding leaves room for ours.
 *
 * It is a select and not a set of radios because the list is a label for
 * something already known - where the booking came from - rather than a
 * choice the person is comparing options for.
 */
export function SelectField({
  label,
  hint,
  error,
  options,
  ...props
}: {
  label: string;
  hint?: ReactNode;
  error?: string;
  options: { value: string; label: string }[];
  ref?: React.Ref<HTMLSelectElement>;
} & React.SelectHTMLAttributes<HTMLSelectElement>) {
  const id = props.id ?? props.name;
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;

  return (
    <div className="flex flex-col gap-1.5">
      <LabelRow id={id} label={label} />
      <div className="relative">
        <select
          id={id}
          {...props}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={`w-full min-w-0 appearance-none rounded-xl border bg-porcelain py-3 pr-11 pl-3.5 text-base text-ink outline-none transition-colors focus-visible:ring-2 ${
            error
              ? 'border-rust focus-visible:border-rust focus-visible:ring-rust/20'
              : 'border-sand-deep focus-visible:border-lagoon focus-visible:ring-lagoon/40'
          }`}
        >
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <svg
          viewBox="0 0 16 16"
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 right-3.5 my-auto size-4 text-ink-soft"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.6}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M4 6l4 4 4-4" />
        </svg>
      </div>
      {hint && hintId && <FieldHint id={hintId}>{hint}</FieldHint>}
      {error && errorId && <FieldError id={errorId}>{error}</FieldError>}
    </div>
  );
}

/**
 * A password field with a control that reveals what has been typed.
 *
 * The control is a real button inside the field, so it is reachable by Tab
 * and operable with Space or Enter; its accessible name says what it will do
 * next, and the state is also carried by `aria-pressed`. Revealing is what
 * lets somebody check a long passphrase without clearing the field, and on a
 * sunlit terrace that is the difference between signing in and not.
 */
export function PasswordField({
  label,
  labelAction,
  hint,
  error,
  ...props
}: {
  label: string;
  labelAction?: ReactNode;
  hint?: ReactNode;
  error?: string;
  ref?: React.Ref<HTMLInputElement>;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  const [shown, setShown] = useState(false);

  const id = props.id ?? props.name;
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;

  return (
    <div className="flex flex-col gap-1.5">
      <LabelRow id={id} label={label} action={labelAction} />
      <div className="relative">
        <input
          id={id}
          type={shown ? 'text' : 'password'}
          {...props}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={inputClass(Boolean(error), true)}
        />
        <button
          type="button"
          onClick={() => setShown((value) => !value)}
          aria-pressed={shown}
          title={shown ? 'Hide password' : 'Show password'}
          className="absolute inset-y-0 right-0 inline-flex w-12 items-center justify-center rounded-r-xl text-ink-soft transition-colors hover:text-ink focus-ring"
        >
          <span className="sr-only">{shown ? 'Hide password' : 'Show password'}</span>
          <svg
            viewBox="0 0 20 20"
            aria-hidden="true"
            className="size-[1.125rem]"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M1.9 10S5 4.6 10 4.6 18.1 10 18.1 10 15 15.4 10 15.4 1.9 10 1.9 10Z" />
            <circle cx="10" cy="10" r="2.4" />
            {!shown && <path d="M3.6 3.6l12.8 12.8" />}
          </svg>
        </button>
      </div>
      {hint && hintId && <FieldHint id={hintId}>{hint}</FieldHint>}
      {error && errorId && <FieldError id={errorId}>{error}</FieldError>}
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Actions
 * ------------------------------------------------------------------ */

/** A small ring that turns while an action is in flight. */
function Whirl() {
  return (
    <span
      aria-hidden="true"
      className="size-4 shrink-0 animate-spin rounded-full border-2 border-current/30 border-t-current"
    />
  );
}

/**
 * The one prominent action on a screen, plus its quieter companions.
 *
 * While pending, the label stays put and a ring turns beside it: a button
 * that rewrites itself changes width under the pointer and loses the word the
 * person was about to confirm. `pending` also disables the button, so a slow
 * submission cannot be sent twice by an impatient second tap.
 */
export function Button({
  children,
  variant = 'primary',
  width = 'auto',
  pending = false,
  pendingLabel,
  ...props
}: {
  children: ReactNode;
  variant?: 'primary' | 'secondary' | 'danger';
  width?: 'auto' | 'full';
  pending?: boolean;
  pendingLabel?: string;
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  const base =
    'inline-flex min-h-12 items-center justify-center gap-2.5 rounded-xl px-5 py-3 text-base font-medium transition-colors focus-ring disabled:cursor-not-allowed disabled:opacity-55';

  const span = width === 'full' ? 'w-full' : 'w-full sm:w-auto';

  const variants = {
    primary: 'bg-lagoon text-porcelain hover:bg-lagoon-dark',
    secondary: 'border border-sand-deep bg-porcelain text-ink hover:bg-sand-soft',
    danger: 'border border-rust/35 bg-porcelain text-rust hover:bg-rust/10',
  } as const;

  return (
    <button
      {...props}
      aria-busy={pending || undefined}
      disabled={props.disabled || pending}
      className={`${base} ${span} ${variants[variant]}`}
    >
      {pending && <Whirl />}
      <span>{pending && pendingLabel ? pendingLabel : children}</span>
    </button>
  );
}

/**
 * A link that looks like a button.
 *
 * Wrapping a `<button>` in a `<Link>` nests one interactive element inside
 * another: the markup is invalid, screen readers announce it twice, and what
 * a keyboard lands on depends on the browser. Something that navigates is an
 * anchor, and only its styling is borrowed from the button.
 */
export function ButtonLink({
  href,
  children,
  variant = 'primary',
  width = 'auto',
}: {
  href: string;
  children: ReactNode;
  variant?: 'primary' | 'secondary';
  width?: 'auto' | 'full';
}) {
  const base =
    'inline-flex min-h-12 items-center justify-center gap-2.5 rounded-xl px-5 py-3 text-base font-medium no-underline transition-colors focus-ring';

  const span = width === 'full' ? 'w-full' : 'w-full sm:w-auto';

  const variants = {
    primary: 'bg-lagoon text-porcelain hover:bg-lagoon-dark',
    secondary: 'border border-sand-deep bg-porcelain text-ink hover:bg-sand-soft',
  } as const;

  return (
    <Link href={href} className={`${base} ${span} ${variants[variant]}`}>
      {children}
    </Link>
  );
}

/**
 * The row-level actions on the Team and Platform lists.
 *
 * Still 44px tall: these sit next to each other, often next to a destructive
 * one, so a short control would be the easiest thing on the screen to mis-tap.
 */
export function SmallButton({
  children,
  tone = 'neutral',
  pending = false,
  ...props
}: {
  children: ReactNode;
  tone?: 'neutral' | 'danger';
  pending?: boolean;
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  const tones =
    tone === 'danger'
      ? 'border-rust/30 text-rust hover:bg-rust/10'
      : 'border-sand-deep text-ink hover:bg-sand-soft';

  return (
    <button
      type="button"
      {...props}
      aria-busy={pending || undefined}
      disabled={props.disabled || pending}
      className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border bg-porcelain px-3.5 text-sm font-medium whitespace-nowrap transition-colors focus-ring disabled:cursor-not-allowed disabled:opacity-55 ${tones}`}
    >
      {pending && <Whirl />}
      {children}
    </button>
  );
}

export type MenuAction = {
  label: string;
  onSelect: () => void;
  tone?: 'neutral' | 'danger';
};

/**
 * The actions for one row of a list, behind a single control.
 *
 * Rendered only when there is at least one allowed action to put in it: an
 * empty menu is a dead end, and a disabled one invites the tap anyway. It is
 * a disclosure rather than an ARIA menu — the panel is a short list of
 * buttons, and Escape closes it and hands focus back, which is the behaviour
 * people actually reach for.
 */
export function ActionMenu({
  label,
  actions,
  disabled = false,
}: {
  /** Names the row, so two menus on a page are told apart when read aloud. */
  label: string;
  actions: MenuAction[];
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const wrapper = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;

    panel.current?.querySelector<HTMLElement>('button')?.focus();

    function onPointerDown(event: PointerEvent) {
      if (!wrapper.current?.contains(event.target as Node)) setOpen(false);
    }

    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Escape' || !open) return;
    event.stopPropagation();
    setOpen(false);
    button.current?.focus();
  }

  if (actions.length === 0) return null;

  return (
    <div ref={wrapper} className="relative" onKeyDown={onKeyDown}>
      <button
        ref={button}
        type="button"
        disabled={disabled}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
        className="inline-flex size-11 items-center justify-center rounded-lg border border-sand-deep bg-porcelain text-ink-soft transition-colors hover:bg-sand-soft hover:text-ink focus-ring disabled:cursor-not-allowed disabled:opacity-55"
      >
        <span className="sr-only">Actions for {label}</span>
        <svg viewBox="0 0 20 20" aria-hidden="true" className="size-[1.125rem]" fill="currentColor">
          <circle cx="10" cy="4.5" r="1.5" />
          <circle cx="10" cy="10" r="1.5" />
          <circle cx="10" cy="15.5" r="1.5" />
        </svg>
      </button>

      <div
        id={panelId}
        ref={panel}
        className={
          open
            ? 'absolute top-full right-0 z-20 mt-1.5 flex w-52 flex-col rounded-xl border border-sand-deep bg-porcelain p-1.5 shadow-[0_8px_24px_rgba(21,41,44,0.14)]'
            : 'hidden'
        }
      >
        {actions.map((action) => (
          <button
            key={action.label}
            type="button"
            onClick={() => {
              setOpen(false);
              action.onSelect();
            }}
            className={`flex min-h-11 items-center rounded-lg px-3 text-left text-sm font-medium transition-colors focus-ring ${
              action.tone === 'danger' ? 'text-rust hover:bg-rust/10' : 'text-ink hover:bg-sand-soft'
            }`}
          >
            {action.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * A link that stands on its own line rather than inside a sentence, so it
 * needs a real tap target.
 */
export function TextLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link
      href={href}
      className="-my-2 inline-flex min-h-11 items-center py-2 text-sm font-medium text-lagoon underline-offset-4 hover:underline focus-ring"
    >
      {children}
    </Link>
  );
}

/** The same affordance inside a sentence, where a tap target would be wrong. */
export function InlineLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link
      href={href}
      className="font-medium text-lagoon underline-offset-4 hover:underline focus-ring"
    >
      {children}
    </Link>
  );
}

/* ------------------------------------------------------------------ *
 * States
 * ------------------------------------------------------------------ */

/**
 * A short message about the screen's state.
 *
 * `attention` is apricot, as the design plan specifies; `error` adds a rust
 * rule and is announced; `calm` is the quiet, informational one.
 */
export function Notice({
  tone = 'attention',
  title,
  children,
  action,
}: {
  tone?: 'attention' | 'calm' | 'error';
  title?: string;
  children: ReactNode;
  /** The recovery actions, below the message. */
  action?: ReactNode;
}) {
  const styles = {
    attention: 'bg-apricot/30 text-ink',
    calm: 'border border-sand-deep bg-sand-soft text-ink',
    error: 'border border-rust/25 border-l-4 border-l-rust bg-rust/5 text-ink',
  }[tone];

  return (
    <div
      role={tone === 'error' ? 'alert' : undefined}
      className={`rounded-xl px-4 py-3.5 text-sm leading-relaxed break-anywhere ${styles}`}
    >
      {title && <p className="font-semibold">{title}</p>}
      <div className={title ? 'mt-1.5' : ''}>{children}</div>
      {action && <div className="mt-3 flex flex-wrap gap-2">{action}</div>}
    </div>
  );
}

/** Never stretches: it is a label, not a bar. */
export function RoleBadge({ role }: { role: 'OWNER' | 'RECEPTION' | 'HOUSEKEEPING' }) {
  const styles =
    role === 'OWNER'
      ? 'border-lagoon/25 bg-lagoon/10 text-lagoon'
      : role === 'HOUSEKEEPING'
        ? 'border-apricot bg-apricot/25 text-ink'
        : 'border-sand-deep bg-sand-soft text-ink-soft';

  return (
    <span
      className={`inline-flex w-fit shrink-0 items-center rounded-full border px-2.5 py-1 text-xs font-semibold tracking-[0.08em] whitespace-nowrap uppercase ${styles}`}
    >
      {{ OWNER: 'Owner', RECEPTION: 'Reception', HOUSEKEEPING: 'Housekeeping' }[role]}
    </span>
  );
}

/** A plain status word, with a dot so it reads at a glance mid-shift. */
export function StatusDot({
  tone,
  children,
}: {
  tone: 'ok' | 'waiting' | 'stale';
  children: ReactNode;
}) {
  const dot = { ok: 'bg-lagoon', waiting: 'bg-apricot', stale: 'bg-rust' }[tone];

  return (
    <span className="inline-flex items-center gap-2 text-sm text-ink-soft">
      <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${dot}`} />
      {children}
    </span>
  );
}

/** Shown wherever a list is legitimately empty, instead of a blank area. */
export function EmptyState({
  title,
  children,
  action,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="rounded-xl border border-dashed border-sand-deep px-4 py-10 text-center">
      <SeranDeskMark className="mx-auto mb-3 size-6 text-ink-soft/40" />
      <p className="font-medium text-ink">{title}</p>
      {children && <p className="mx-auto mt-1.5 max-w-sm text-sm text-ink-soft">{children}</p>}
      {action && <div className="mt-5 flex justify-center">{action}</div>}
    </div>
  );
}

/**
 * A request that did not come back, as distinct from a list that is empty.
 *
 * The difference matters: "nobody here yet" invites an invitation, while this
 * says the screen does not know, and offers the one thing worth doing. No
 * figure is ever shown beside it, because a failed read is not a count of
 * zero.
 */
export function LoadFailure({
  title,
  children,
  onRetry,
  retrying = false,
  retryLabel = 'Retry',
  extra,
}: {
  title: string;
  children?: ReactNode;
  onRetry?: () => void;
  retrying?: boolean;
  retryLabel?: string;
  extra?: ReactNode;
}) {
  return (
    <div
      role="alert"
      className="rounded-2xl border border-sand-deep bg-porcelain px-5 py-6 text-center"
    >
      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
        className="mx-auto mb-3 size-6 text-ink-soft/50"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.6}
        strokeLinecap="round"
      >
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7.5v5M12 16.2h.01" />
      </svg>
      <p className="font-medium text-ink">{title}</p>
      {children && (
        <p className="mx-auto mt-1.5 max-w-sm text-sm leading-relaxed text-ink-soft break-anywhere">
          {children}
        </p>
      )}
      {(onRetry || extra) && (
        <div className="mt-5 flex flex-col items-center justify-center gap-2 sm:flex-row">
          {onRetry && (
            <SmallButton onClick={onRetry} pending={retrying} disabled={retrying}>
              {retryLabel}
            </SmallButton>
          )}
          {extra}
        </div>
      )}
    </div>
  );
}

/**
 * One entry in a list: a description that may be long, and its actions.
 *
 * `min-w-0` on the row and on the text side is what lets a 120-character email
 * address wrap instead of pushing the actions off the side of the card.
 */
export function Row({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-3 border-t border-sand-deep py-4 first:border-t-0 first:pt-0 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      {children}
    </div>
  );
}

export function RowText({ children }: { children: ReactNode }) {
  return <div className="min-w-0 break-anywhere">{children}</div>;
}

export function RowActions({ children }: { children: ReactNode }) {
  return <div className="flex shrink-0 flex-wrap items-center gap-2">{children}</div>;
}

export function Spinner({ label = 'Loading…' }: { label?: string }) {
  return (
    <p className="flex items-center justify-center gap-2.5 py-10 text-sm text-ink-soft">
      <span
        aria-hidden="true"
        className="size-4 animate-spin rounded-full border-2 border-ink-soft/25 border-t-ink-soft"
      />
      {label}
    </p>
  );
}

/**
 * The title of a workspace screen, with a count beside it and its one primary
 * action at the far end — all on one line once there is room for it.
 *
 * Operational screens are set in the sans face: the serif is the public
 * entrance's voice, and a heading somebody reads forty times a shift should
 * be plain.
 */
export function PageHeader({
  title,
  meta,
  hint,
  action,
}: {
  title: string;
  /** A count or status that belongs with the title rather than under it. */
  meta?: ReactNode;
  hint?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-4 border-b border-sand-deep pb-5 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
      <div className="min-w-0">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h1 className="text-[1.625rem] leading-tight font-semibold tracking-[-0.01em] text-ink break-anywhere">
            {title}
          </h1>
          {meta && <p className="text-sm text-ink-soft">{meta}</p>}
        </div>
        {hint && <p className="mt-1.5 text-sm leading-relaxed text-ink-soft">{hint}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}
