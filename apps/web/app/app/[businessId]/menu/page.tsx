'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  EmptyState,
  LoadFailure,
  Notice,
  PageHeader,
  SmallButton,
  Spinner,
} from '../../../components/ui';
import { hasRooms, useWorkspace } from '../../../components/workspace';
import { api, type MenuItem, type MenuSection, type RateView } from '@/lib/api';
import { amountInput, formatMoney, formatRate, parseAmount, parseRate } from '@/lib/billing';
import { errorsFrom, formatCheckedIn } from '@/lib/check-in';
import { friendly, kindOf, type ApiFailure } from '@/lib/messages';

/**
 * The villa's menus and its dollar rate.
 *
 * - The dollar rate turns Booking.com's US-dollar prices into rupees on the
 *   bill. The market rate is fetched by itself; the Owner may set a house
 *   rate, which wins while it is set. A finalised bill keeps the rate it was
 *   finalised at, so changing the rate never changes a bill already given.
 * - The free breakfast menu is what is included; it is never charged.
 * - The paid menu is what the desk adds to a bill with one press.
 *
 * The Owner edits; Reception reads, so it can answer a guest's question.
 * A dish that is no longer served is retired, not deleted, so bills that
 * already carry it still read correctly.
 */

type Load<T> =
  | { kind: 'loading' }
  | { kind: 'failed'; message: string; retryable: boolean }
  | { kind: 'ready'; data: T };

function failedState(failure: ApiFailure, context: 'menu' | 'rate'): Load<never> {
  return {
    kind: 'failed',
    message: friendly(failure, context),
    retryable: kindOf(failure) !== 'denied',
  };
}

export default function MenuPage() {
  const { businessId, business, role } = useWorkspace();
  const isOwner = role === 'OWNER';
  const villa = hasRooms(business.type);

  if (!villa) {
    return (
      <>
        <PageHeader title="Menu & rates" />
        <EmptyState title="Menus and rates are for villas">
          Bills go with stays, and this workspace has no rooms.
        </EmptyState>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Menu & rates"
        hint={
          isOwner
            ? 'The dollar rate bills use, the free breakfast menu, and the paid dishes the desk adds to a bill.'
            : 'The dollar rate bills use, and the menus. Only the Owner can change them.'
        }
      />
      <div className="mt-6 grid gap-8 xl:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
        <RateCard businessId={businessId} isOwner={isOwner} />
        <Menus businessId={businessId} isOwner={isOwner} />
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ *
 * The dollar rate
 * ------------------------------------------------------------------ */

function RateCard({ businessId, isOwner }: { businessId: string; isOwner: boolean }) {
  const [state, setState] = useState<Load<RateView>>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshNote, setRefreshNote] = useState<{ tone: 'ok' | 'error'; text: string } | null>(
    null,
  );
  const [editing, setEditing] = useState(false);
  const [house, setHouse] = useState('');
  const [houseError, setHouseError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const result = await api.exchangeRate(businessId);
      if (cancelled) return;
      setState(
        result.ok
          ? { kind: 'ready', data: result.data.rate }
          : failedState(result as ApiFailure, 'rate'),
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [businessId, attempt]);

  async function refresh() {
    setRefreshing(true);
    setRefreshNote(null);
    const result = await api.refreshExchangeRate(businessId);
    setRefreshing(false);
    if (!result.ok) {
      setRefreshNote({ tone: 'error', text: friendly(result as ApiFailure, 'rate') });
      return;
    }
    setState({ kind: 'ready', data: result.data.rate });
    setRefreshNote(
      result.data.refreshed
        ? { tone: 'ok', text: 'Market rate updated.' }
        : { tone: 'error', text: result.data.problem ?? 'The market rate could not be fetched.' },
    );
  }

  async function saveHouse() {
    if (parseRate(house) === null) {
      setHouseError('Enter how many rupees one US dollar is, like 298.50.');
      return;
    }
    setSaving(true);
    setHouseError(null);
    const result = await api.setHouseRate(businessId, house);
    setSaving(false);
    if (result.ok) {
      setState({ kind: 'ready', data: result.data.rate });
      setEditing(false);
      return;
    }
    const failure = result as ApiFailure;
    setHouseError(errorsFrom(failure.detail)?.rate ?? friendly(failure, 'rate'));
  }

  async function clearHouse() {
    setSaving(true);
    setHouseError(null);
    const result = await api.clearHouseRate(businessId);
    setSaving(false);
    if (result.ok) setState({ kind: 'ready', data: result.data.rate });
    else setHouseError(friendly(result as ApiFailure, 'rate'));
  }

  return (
    <section id="rate" aria-labelledby="rate-title" className="flex flex-col gap-3 scroll-mt-24">
      <div>
        <h2 id="rate-title" className="font-semibold text-ink">
          US dollar rate
        </h2>
        <p className="text-sm text-ink-soft">
          Turns US-dollar room charges, such as Booking.com’s, into rupees on the bill.
        </p>
      </div>
      <div className="flex flex-col gap-4 rounded-2xl border border-sand-deep bg-porcelain p-5">
        {state.kind === 'loading' && <Spinner label="Getting the rate…" />}
        {state.kind === 'failed' && (
          <LoadFailure
            title="The rate did not load"
            onRetry={
              state.retryable
                ? () => {
                    setState({ kind: 'loading' });
                    setAttempt((n) => n + 1);
                  }
                : undefined
            }
          >
            {state.message}
          </LoadFailure>
        )}
        {state.kind === 'ready' && (
          <>
            <div>
              <p className="text-xs font-semibold tracking-wide text-ink-soft uppercase">
                Bills use now
              </p>
              {state.data.rate === null ? (
                <p className="mt-1 text-base font-medium text-rust">
                  No rate yet. Dollar room charges cannot be totalled until there is one.
                </p>
              ) : (
                <p className="mt-1 font-display text-3xl text-ink tabular-nums">
                  1 USD = LKR {formatRate(state.data.rate)}
                </p>
              )}
              {state.data.source && (
                <p className="mt-1 text-sm text-ink-soft">
                  {state.data.source === 'HOUSE' ? 'Your house rate' : 'The market rate'}
                </p>
              )}
            </div>

            <dl className="grid gap-3 border-t border-sand-deep pt-4 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-ink-soft">Market rate</dt>
                <dd className="font-medium text-ink">
                  {state.data.market ? (
                    <>
                      {formatRate(state.data.market.rate)}
                      <span className="block text-xs font-normal text-ink-soft">
                        as of {formatCheckedIn(state.data.market.asOf)}
                      </span>
                    </>
                  ) : (
                    'Not fetched yet'
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-ink-soft">House rate</dt>
                <dd className="font-medium text-ink">
                  {state.data.house ? (
                    <>
                      {formatRate(state.data.house.rate)}
                      {(state.data.house.setBy || state.data.house.setAt) && (
                        <span className="block text-xs font-normal text-ink-soft">
                          set
                          {state.data.house.setBy ? ` by ${state.data.house.setBy.name}` : ''}
                          {state.data.house.setAt
                            ? `, ${formatCheckedIn(state.data.house.setAt)}`
                            : ''}
                        </span>
                      )}
                    </>
                  ) : (
                    'Not set'
                  )}
                </dd>
              </div>
            </dl>

            <div className="flex flex-wrap gap-2">
              {isOwner && (
                <SmallButton pending={refreshing} onClick={() => void refresh()}>
                  Refresh market rate
                </SmallButton>
              )}
              {isOwner && !editing && (
                <SmallButton
                  onClick={() => {
                    setHouse(state.data.house ? formatRate(state.data.house.rate) : '');
                    setHouseError(null);
                    setEditing(true);
                  }}
                >
                  {state.data.house ? 'Change house rate' : 'Set a house rate'}
                </SmallButton>
              )}
              {isOwner && !editing && state.data.house && (
                <SmallButton tone="danger" pending={saving} onClick={() => void clearHouse()}>
                  Use the market rate
                </SmallButton>
              )}
            </div>
            {refreshNote && (
              <p
                role={refreshNote.tone === 'error' ? 'alert' : 'status'}
                className={`text-sm ${refreshNote.tone === 'error' ? 'font-medium text-rust' : 'text-lagoon'}`}
              >
                {refreshNote.text}
              </p>
            )}

            {isOwner && editing && (
              <form
                noValidate
                onSubmit={(event) => {
                  event.preventDefault();
                  void saveHouse();
                }}
                className="flex flex-col gap-2 border-t border-sand-deep pt-4"
              >
                <label htmlFor="house-rate" className="text-sm font-medium text-ink">
                  Rupees for one US dollar
                </label>
                <div className="flex gap-2">
                  <input
                    id="house-rate"
                    inputMode="decimal"
                    autoComplete="off"
                    autoFocus
                    value={house}
                    placeholder="298.50"
                    onChange={(event) => {
                      setHouse(event.target.value);
                      if (houseError) setHouseError(null);
                    }}
                    aria-invalid={houseError ? true : undefined}
                    aria-describedby="house-rate-hint"
                    className={inputClass(Boolean(houseError))}
                  />
                  <SmallButton type="submit" pending={saving}>
                    Save
                  </SmallButton>
                  <SmallButton type="button" disabled={saving} onClick={() => setEditing(false)}>
                    Cancel
                  </SmallButton>
                </div>
                {houseError ? (
                  <p role="alert" className="text-sm font-medium text-rust">
                    {houseError}
                  </p>
                ) : (
                  <p id="house-rate-hint" className="text-xs text-ink-soft">
                    Bills use this instead of the market rate until you clear it. Bills already
                    finalised keep their rate.
                  </p>
                )}
              </form>
            )}
          </>
        )}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ *
 * The menus
 * ------------------------------------------------------------------ */

const SECTIONS: { section: MenuSection; title: string; hint: string }[] = [
  {
    section: 'FREE_BREAKFAST',
    title: 'Free breakfast',
    hint: 'Included with the stay. Never charged on a bill.',
  },
  {
    section: 'PAID',
    title: 'Paid menu',
    hint: 'The desk adds these to a guest’s bill with one press.',
  },
];

function Menus({ businessId, isOwner }: { businessId: string; isOwner: boolean }) {
  const [state, setState] = useState<Load<MenuItem[]>>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const result = await api.menu(businessId);
      if (cancelled) return;
      setState(
        result.ok
          ? { kind: 'ready', data: result.data.items }
          : failedState(result as ApiFailure, 'menu'),
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [businessId, attempt]);

  const put = useCallback((item: MenuItem) => {
    setState((current) => {
      if (current.kind !== 'ready') return current;
      const exists = current.data.some((entry) => entry.id === item.id);
      return {
        kind: 'ready',
        data: exists
          ? current.data.map((entry) => (entry.id === item.id ? item : entry))
          : [...current.data, item],
      };
    });
  }, []);

  if (state.kind === 'loading') return <Spinner label="Getting the menu…" />;
  if (state.kind === 'failed') {
    return (
      <LoadFailure
        title="The menu did not load"
        onRetry={
          state.retryable
            ? () => {
                setState({ kind: 'loading' });
                setAttempt((n) => n + 1);
              }
            : undefined
        }
      >
        {state.message}
      </LoadFailure>
    );
  }

  return (
    <div className="flex flex-col gap-8">
      {SECTIONS.map(({ section, title, hint }) => (
        <MenuSectionCard
          key={section}
          businessId={businessId}
          isOwner={isOwner}
          section={section}
          title={title}
          hint={hint}
          items={state.data.filter((item) => item.section === section)}
          onSaved={put}
        />
      ))}
    </div>
  );
}

function MenuSectionCard({
  businessId,
  isOwner,
  section,
  title,
  hint,
  items,
  onSaved,
}: {
  businessId: string;
  isOwner: boolean;
  section: MenuSection;
  title: string;
  hint: string;
  items: MenuItem[];
  onSaved: (item: MenuItem) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [toggleError, setToggleError] = useState<{ id: string; message: string } | null>(null);
  const [toggling, setToggling] = useState<string | null>(null);
  const active = items.filter((item) => item.active);
  const retired = items.filter((item) => !item.active);

  async function setActive(item: MenuItem, next: boolean) {
    setToggling(item.id);
    setToggleError(null);
    const result = await api.updateMenuItem(businessId, item.id, { active: next });
    setToggling(null);
    if (result.ok) onSaved(result.data.item);
    else setToggleError({ id: item.id, message: friendly(result as ApiFailure, 'save-menu') });
  }

  const row = (item: MenuItem): ReactNode =>
    editingId === item.id ? (
      <li key={item.id} className="py-3">
        <DishForm
          businessId={businessId}
          section={section}
          item={item}
          onSaved={(saved) => {
            onSaved(saved);
            setEditingId(null);
          }}
          onCancel={() => setEditingId(null)}
        />
      </li>
    ) : (
      <li key={item.id} className="flex flex-col gap-1 py-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p
              className={`font-medium break-anywhere ${item.active ? 'text-ink' : 'text-ink-soft line-through'}`}
            >
              {item.name}
            </p>
            {item.description && (
              <p className="text-sm text-ink-soft break-anywhere">{item.description}</p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {section === 'PAID' && (
              <span className="text-sm font-semibold text-ink tabular-nums">
                {formatMoney(item.price)}
              </span>
            )}
            {isOwner && item.active && (
              <SmallButton onClick={() => setEditingId(item.id)} aria-label={`Edit ${item.name}`}>
                Edit
              </SmallButton>
            )}
            {isOwner && (
              <SmallButton
                tone={item.active ? 'danger' : 'neutral'}
                pending={toggling === item.id}
                disabled={toggling !== null && toggling !== item.id}
                onClick={() => void setActive(item, !item.active)}
                aria-label={item.active ? `Stop serving ${item.name}` : `Serve ${item.name} again`}
              >
                {item.active ? 'Retire' : 'Restore'}
              </SmallButton>
            )}
          </div>
        </div>
        {toggleError?.id === item.id && (
          <p role="alert" className="text-sm font-medium text-rust">
            {toggleError.message}
          </p>
        )}
      </li>
    );

  return (
    <section aria-labelledby={`menu-${section}`} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id={`menu-${section}`} className="font-semibold text-ink">
            {title}
          </h2>
          <p className="text-sm text-ink-soft">{hint}</p>
        </div>
        {isOwner && !adding && (
          <SmallButton onClick={() => setAdding(true)}>+ Add a dish</SmallButton>
        )}
      </div>
      <div className="rounded-2xl border border-sand-deep bg-porcelain px-5 py-2">
        {adding && (
          <div className="border-b border-sand-deep py-3">
            <DishForm
              businessId={businessId}
              section={section}
              onSaved={(saved) => {
                onSaved(saved);
                setAdding(false);
              }}
              onCancel={() => setAdding(false)}
            />
          </div>
        )}
        {active.length === 0 && !adding ? (
          <p className="py-4 text-sm text-ink-soft">
            {isOwner ? 'No dishes yet. Add the first one.' : 'No dishes yet.'}
          </p>
        ) : (
          <ul className="divide-y divide-sand-deep">{active.map(row)}</ul>
        )}
        {retired.length > 0 && (
          <details className="border-t border-sand-deep py-3">
            <summary className="cursor-pointer rounded text-sm font-medium text-ink-soft focus-ring">
              Retired ({retired.length})
            </summary>
            <ul className="divide-y divide-sand-deep">{retired.map(row)}</ul>
          </details>
        )}
      </div>
    </section>
  );
}

function DishForm({
  businessId,
  section,
  item,
  onSaved,
  onCancel,
}: {
  businessId: string;
  section: MenuSection;
  item?: MenuItem;
  onSaved: (item: MenuItem) => void;
  onCancel: () => void;
}) {
  const paid = section === 'PAID';
  const [name, setName] = useState(item?.name ?? '');
  const [description, setDescription] = useState(item?.description ?? '');
  const [price, setPrice] = useState(item && paid ? amountInput(item.price) : '');
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function save() {
    const next: Record<string, string> = {};
    if (!name.trim()) next.name = 'Enter the dish’s name.';
    if (paid) {
      const cents = parseAmount(price);
      if (cents === null || cents === 0)
        next.price = 'Enter the price in rupees, like 1500 or 1500.50.';
    }
    setErrors(next);
    setFormError(null);
    if (Object.keys(next).length) return;

    setSaving(true);
    const body = {
      name,
      description: description.trim() || null,
      ...(paid ? { price } : {}),
    };
    const result = item
      ? await api.updateMenuItem(businessId, item.id, body)
      : await api.addMenuItem(businessId, { section, ...body });
    setSaving(false);
    if (result.ok) {
      onSaved(result.data.item);
      return;
    }
    const failure = result as ApiFailure;
    const fields = errorsFrom(failure.detail);
    if (fields) setErrors(fields);
    else setFormError(friendly(failure, 'save-menu'));
  }

  const idBase = `${section}-${item?.id ?? 'new'}`;

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
      className="flex flex-col gap-3"
    >
      <div className={`grid gap-3 ${paid ? 'sm:grid-cols-[minmax(0,1fr)_9rem]' : ''}`}>
        <TextInput
          id={`${idBase}-name`}
          label="Dish"
          value={name}
          maxLength={80}
          placeholder={paid ? 'Devilled prawns' : 'String hoppers with dhal'}
          error={errors.name}
          autoFocus
          onChange={(value) => {
            setName(value);
            if (errors.name) setErrors({ ...errors, name: undefined });
          }}
        />
        {paid && (
          <TextInput
            id={`${idBase}-price`}
            label="Price (LKR)"
            value={price}
            inputMode="decimal"
            placeholder="1500"
            error={errors.price}
            onChange={(value) => {
              setPrice(value);
              if (errors.price) setErrors({ ...errors, price: undefined });
            }}
          />
        )}
      </div>
      <TextInput
        id={`${idBase}-description`}
        label="Description (optional)"
        value={description}
        maxLength={200}
        error={errors.description}
        onChange={(value) => {
          setDescription(value);
          if (errors.description) setErrors({ ...errors, description: undefined });
        }}
      />
      {formError && <Notice tone="error">{formError}</Notice>}
      <div className="flex gap-2">
        <SmallButton type="submit" pending={saving}>
          {item ? 'Save' : 'Add dish'}
        </SmallButton>
        <SmallButton type="button" disabled={saving} onClick={onCancel}>
          Cancel
        </SmallButton>
      </div>
    </form>
  );
}

function TextInput({
  id,
  label,
  value,
  onChange,
  error,
  ...rest
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: string;
  maxLength?: number;
  placeholder?: string;
  inputMode?: 'decimal' | 'text';
  autoFocus?: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium text-ink">
        {label}
      </label>
      <input
        id={id}
        autoComplete="off"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        className={inputClass(Boolean(error))}
        {...rest}
      />
      {error && (
        <p id={`${id}-error`} role="alert" className="text-sm font-medium text-rust">
          {error}
        </p>
      )}
    </div>
  );
}

const inputClass = (error: boolean) =>
  `w-full min-w-0 rounded-xl border bg-porcelain px-3.5 py-2.5 text-base text-ink outline-none transition-colors placeholder:text-ink-soft/55 focus-visible:ring-2 ${
    error
      ? 'border-rust focus-visible:ring-rust/20'
      : 'border-sand-deep focus-visible:border-lagoon focus-visible:ring-lagoon/40'
  }`;
