"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Sheet } from "../../../components/sheet";
import {
  Button,
  ButtonLink,
  EmptyState,
  Field,
  LoadFailure,
  Notice,
  PageHeader,
  SelectField,
  SmallButton,
  Spinner,
} from "../../../components/ui";
import { hasRooms, useWorkspace } from "../../../components/workspace";
import {
  api,
  type Currency,
  type RateSeason,
  type RoomPrices,
  type StayQuote,
} from "@/lib/api";
import { amountInput, parseAmount } from "@/lib/billing";
import { addDays, isIsoDate, todayInZone } from "@/lib/calendar";
import { errorsFrom } from "@/lib/check-in";
import { formatStayDate, friendly, kindOf, type ApiFailure } from "@/lib/messages";
import { QuoteLines } from "../quote-lines";
import {
  adjustBy,
  changeAgainst,
  nightsOf,
  priceText,
  seasonBody,
  seasonProblems,
  type SeasonDraft,
} from "@/lib/prices";

/**
 * What a night costs: each room's usual price, and seasons.
 *
 * The owner sets them here; everyone else reads them. A direct booking's
 * room charge is worked out from them when it is made, and follows the stay
 * when its dates or room change - so this page is where the bill's room line
 * comes from, and it says so.
 */

type Load =
  | { kind: "loading" }
  | { kind: "failed"; message: string; retryable: boolean }
  | { kind: "ready"; prices: RoomPrices };

const CURRENCY_LABEL: Record<Currency, string> = {
  LKR: "Rupees (LKR)",
  USD: "US dollars (USD)",
};

const nightsText = (count: number) =>
  `${count} ${count === 1 ? "night" : "nights"}`;

/** A copy of a set of field errors without some of them. */
function without(errors: Record<string, string>, ...keys: string[]) {
  return Object.fromEntries(
    Object.entries(errors).filter(([key]) => !keys.includes(key)),
  );
}

/** Changes whenever the saved prices do. */
function priceKey(prices: RoomPrices) {
  return `${prices.currency}:${prices.rooms.map((room) => `${room.id}=${room.nightlyRate}`).join(",")}`;
}

/** "20 Dec 2028 – 4 Jan 2029": the first and last night, as people say a season. */
function seasonRange(season: Pick<RateSeason, "start" | "end">) {
  return `${formatStayDate(season.start)} – ${formatStayDate(addDays(season.end, -1))}`;
}

export default function PricesPage() {
  const { businessId, business, role } = useWorkspace();
  const villa = hasRooms(business.type);
  const isOwner = role === "OWNER";
  const today = todayInZone(business.timezone);

  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [seasonForm, setSeasonForm] = useState<RateSeason | "new" | null>(
    null,
  );
  const [said, setSaid] = useState<string | null>(null);

  useEffect(() => {
    if (!villa) return;
    let live = true;
    void api.roomPrices(businessId).then((result) => {
      if (!live) return;
      if (result.ok) setLoad({ kind: "ready", prices: result.data.prices });
      else {
        const failure = result as ApiFailure;
        setLoad({
          kind: "failed",
          message: friendly(failure, "room-prices"),
          retryable: kindOf(failure) !== "denied",
        });
      }
    });
    return () => {
      live = false;
    };
  }, [businessId, villa, attempt]);

  if (!villa) {
    return (
      <>
        <PageHeader title="Room prices" />
        <EmptyState title="Room prices are for villas">
          This workspace has no rooms to price.
        </EmptyState>
      </>
    );
  }

  const prices = load.kind === "ready" ? load.prices : null;
  const fresh = (next: RoomPrices, message: string) => {
    setLoad({ kind: "ready", prices: next });
    setSaid(message);
  };

  return (
    <>
      <PageHeader
        title="Room prices"
        meta={prices ? CURRENCY_LABEL[prices.currency] : undefined}
        hint={
          isOwner
            ? "What a night costs in each room. A new direct booking gets its room charge from here, and the charge follows the stay when its dates or room change."
            : "What a night costs in each room. New direct bookings are charged from these. Only the Owner can change them."
        }
        action={
          isOwner && prices && prices.rooms.length > 0 ? (
            <Button
              variant="secondary"
              onClick={() => {
                setSaid(null);
                setSeasonForm("new");
              }}
            >
              Add a season
            </Button>
          ) : undefined
        }
      />

      {/* One live region, always there, so each message is announced once. */}
      <div aria-live="polite" className={said ? "mt-5" : ""}>
        {said && <Notice tone="calm">{said}</Notice>}
      </div>

      {load.kind === "loading" && (
        <div className="mt-6">
          <Spinner label="Loading the room prices…" />
        </div>
      )}
      {load.kind === "failed" && (
        <div className="mt-6">
          <LoadFailure
            title="The room prices did not load"
            onRetry={
              load.retryable
                ? () => {
                    setLoad({ kind: "loading" });
                    setAttempt((count) => count + 1);
                  }
                : undefined
            }
          >
            {load.message}
          </LoadFailure>
        </div>
      )}

      {prices && prices.rooms.length === 0 && (
        <div className="mt-6">
          <EmptyState
            title="No rooms yet"
            action={
              isOwner ? (
                <ButtonLink href={`/app/${businessId}/rooms`}>
                  Add your rooms
                </ButtonLink>
              ) : undefined
            }
          >
            Each room gets a price once it is added.
          </EmptyState>
        </div>
      )}

      {prices && prices.rooms.length > 0 && (
        <div className="mt-6 grid gap-8 xl:grid-cols-[minmax(0,28rem)_minmax(0,1fr)]">
          <div className="flex flex-col gap-8">
            <NightlyPrices
              // Fresh prices (a save) start the form again from them.
              key={priceKey(prices)}
              businessId={businessId}
              prices={prices}
              isOwner={isOwner}
              onSaved={(next) => fresh(next, "Prices saved. New bookings use them from now on.")}
            />
            <PriceCheck businessId={businessId} prices={prices} today={today} />
          </div>
          <Seasons
            businessId={businessId}
            prices={prices}
            today={today}
            isOwner={isOwner}
            onAdd={() => {
              setSaid(null);
              setSeasonForm("new");
            }}
            onEdit={(season) => {
              setSaid(null);
              setSeasonForm(season);
            }}
            onRemoved={(next, name) => fresh(next, `${name} removed. Its nights use the usual prices again.`)}
          />
        </div>
      )}

      {prices && seasonForm && (
        <SeasonSheet
          businessId={businessId}
          prices={prices}
          season={seasonForm === "new" ? null : seasonForm}
          today={today}
          onClose={() => setSeasonForm(null)}
          onSaved={(next, season, created) => {
            setSeasonForm(null);
            fresh(
              next,
              `${season.name} ${created ? "added" : "saved"}: ${seasonRange(season)}, ${nightsText(season.nights)}.`,
            );
          }}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// The usual nightly prices
// ---------------------------------------------------------------------------

function NightlyPrices({
  businessId,
  prices,
  isOwner,
  onSaved,
}: {
  businessId: string;
  prices: RoomPrices;
  isOwner: boolean;
  onSaved: (prices: RoomPrices) => void;
}) {
  const formId = useId();
  const initial = useMemo(
    () =>
      Object.fromEntries(
        prices.rooms.map((room) => [room.id, amountInput(room.nightlyRate)]),
      ),
    [prices],
  );
  const [typed, setTyped] = useState<Record<string, string>>(initial);
  const [currency, setCurrency] = useState<Currency>(prices.currency);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);


  const changedRooms = prices.rooms.filter(
    (room) => (typed[room.id] ?? "").trim() !== initial[room.id],
  );
  const dirty = changedRooms.length > 0 || currency !== prices.currency;
  const unpriced = prices.rooms.filter((room) => room.nightlyRate === null);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!dirty || saving) return;
    const found: Record<string, string> = {};
    for (const room of changedRooms) {
      const value = (typed[room.id] ?? "").trim();
      if (value === "") continue;
      const amount = parseAmount(value);
      if (amount === null || amount <= 0)
        found[`room:${room.id}`] = "Enter a price for one night, like 25000 or 180.50.";
    }
    setProblems(found);
    setFailure(null);
    if (Object.keys(found).length > 0) {
      document.getElementById(`${formId}-${Object.keys(found)[0].slice(5)}`)?.focus();
      return;
    }

    setSaving(true);
    const result = await api.setRoomPrices(businessId, {
      ...(currency !== prices.currency ? { currency } : {}),
      rooms: changedRooms.map((room) => ({
        roomId: room.id,
        nightlyRate: (typed[room.id] ?? "").trim() || null,
      })),
    });
    setSaving(false);
    if (result.ok) {
      onSaved(result.data.prices);
      return;
    }
    const failed = result as ApiFailure;
    const fields = errorsFrom(failed.detail);
    if (fields) setProblems(fields as Record<string, string>);
    else setFailure(friendly(failed, "save-prices"));
  }

  return (
    <section aria-labelledby={`${formId}-title`} className="flex flex-col gap-3">
      <div>
        <h2 id={`${formId}-title`} className="font-semibold text-ink">
          Usual price a night
        </h2>
        <p className="text-sm text-ink-soft">
          Used for every night that is not in a season.
        </p>
      </div>

      <form
        noValidate
        onSubmit={(event) => void save(event)}
        className="flex flex-col gap-4 rounded-2xl border border-sand-deep bg-porcelain p-5"
      >
        {failure && (
          <Notice tone="error" title="The prices were not saved">
            {failure}
          </Notice>
        )}

        {isOwner && (
          <fieldset>
            <legend className="text-sm font-medium text-ink">Prices are in</legend>
            <div className="mt-2 grid grid-cols-2 gap-2">
              {(["LKR", "USD"] as const).map((option) => (
                <label
                  key={option}
                  className={`flex min-h-11 cursor-pointer items-center gap-2.5 rounded-xl border px-3.5 text-sm transition-colors focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-lagoon ${
                    currency === option
                      ? "border-lagoon bg-lagoon/8 font-medium text-ink"
                      : "border-sand-deep hover:bg-sand-soft"
                  }`}
                >
                  <input
                    type="radio"
                    name={`${formId}-currency`}
                    value={option}
                    checked={currency === option}
                    onChange={() => setCurrency(option)}
                    className="size-4 accent-lagoon"
                  />
                  {CURRENCY_LABEL[option]}
                </label>
              ))}
            </div>
            {currency !== prices.currency && (
              <p className="mt-2 text-xs leading-relaxed text-ink-soft">
                Every price on this page is read in {currency} from now on,
                seasons included. Bills already made keep their charge.
              </p>
            )}
          </fieldset>
        )}

        <ul className="flex flex-col divide-y divide-sand-deep/70">
          {prices.rooms.map((room) => {
            const error = problems[`room:${room.id}`];
            const value = typed[room.id] ?? "";
            return (
              <li key={room.id} className="flex flex-col gap-1.5 py-3 first:pt-0 last:pb-0">
                <div className="flex items-center gap-3">
                  <label
                    htmlFor={`${formId}-${room.id}`}
                    className="min-w-0 flex-1 text-sm font-medium text-ink break-anywhere"
                  >
                    {room.name}
                  </label>
                  {isOwner ? (
                    <div className="relative w-40 shrink-0">
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-xs font-semibold text-ink-soft"
                      >
                        {currency}
                      </span>
                      <input
                        id={`${formId}-${room.id}`}
                        inputMode="decimal"
                        autoComplete="off"
                        placeholder="Not set"
                        value={value}
                        aria-invalid={error ? true : undefined}
                        aria-describedby={error ? `${formId}-${room.id}-error` : undefined}
                        onChange={(event) => {
                          setTyped((current) => ({ ...current, [room.id]: event.target.value }));
                          setProblems((current) => without(current, `room:${room.id}`));
                        }}
                        className={`w-full rounded-xl border bg-porcelain py-2.5 pr-3 pl-12 text-right text-base text-ink tabular-nums outline-none transition-colors placeholder:text-ink-soft/70 focus-visible:ring-2 ${
                          error
                            ? "border-rust focus-visible:ring-rust/20"
                            : "border-sand-deep focus-visible:border-lagoon focus-visible:ring-lagoon/40"
                        }`}
                      />
                    </div>
                  ) : (
                    <span
                      className={`text-sm tabular-nums ${room.nightlyRate === null ? "text-ink-soft" : "font-medium text-ink"}`}
                    >
                      {room.nightlyRate === null
                        ? "Not set"
                        : priceText(room.nightlyRate, prices.currency)}
                    </span>
                  )}
                </div>
                {error && (
                  <p id={`${formId}-${room.id}-error`} role="alert" className="text-sm font-medium text-rust">
                    {error}
                  </p>
                )}
              </li>
            );
          })}
        </ul>

        {unpriced.length > 0 && !dirty && (
          <p className="rounded-xl bg-apricot/25 px-3.5 py-2.5 text-sm leading-relaxed text-ink">
            {unpriced.length === prices.rooms.length
              ? "No room has a price yet: bills start without a room charge until one is set."
              : `${unpriced.map((room) => room.name).join(", ")} ${unpriced.length === 1 ? "has" : "have"} no price yet: ${unpriced.length === 1 ? "its" : "their"} bills start without a room charge.`}
          </p>
        )}

        {isOwner && (
          <div className="flex flex-col-reverse gap-2 border-t border-sand-deep pt-4 sm:flex-row sm:items-center sm:justify-end">
            {dirty && (
              <p className="text-xs text-ink-soft sm:mr-auto" aria-live="polite">
                {changedRooms.length > 0
                  ? `${changedRooms.length} ${changedRooms.length === 1 ? "price" : "prices"} changed`
                  : "Currency changed"}
              </p>
            )}
            {dirty && (
              <Button
                type="button"
                variant="secondary"
                disabled={saving}
                onClick={() => {
                  setTyped(initial);
                  setCurrency(prices.currency);
                  setProblems({});
                  setFailure(null);
                }}
              >
                Undo changes
              </Button>
            )}
            <Button type="submit" disabled={!dirty} pending={saving} pendingLabel="Saving…">
              Save prices
            </Button>
          </div>
        )}
      </form>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Seasons
// ---------------------------------------------------------------------------

function Seasons({
  businessId,
  prices,
  today,
  isOwner,
  onAdd,
  onEdit,
  onRemoved,
}: {
  businessId: string;
  prices: RoomPrices;
  today: string;
  isOwner: boolean;
  onAdd: () => void;
  onEdit: (season: RateSeason) => void;
  onRemoved: (prices: RoomPrices, name: string) => void;
}) {
  const titleId = useId();
  const [confirming, setConfirming] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [failure, setFailure] = useState<{ id: string; text: string } | null>(null);

  async function remove(season: RateSeason) {
    setRemoving(true);
    setFailure(null);
    const result = await api.removeRateSeason(businessId, season.id);
    setRemoving(false);
    if (result.ok) {
      setConfirming(null);
      onRemoved(result.data.prices, season.name);
      return;
    }
    const failed = result as ApiFailure;
    if (failed.status === 404) {
      // Someone else removed it: read the page again to show what is left.
      setFailure({ id: season.id, text: "This season was already removed. Reload the page to see the seasons as they are." });
      return;
    }
    setFailure({ id: season.id, text: friendly(failed, "remove-season") });
  }

  const usual = new Map(prices.rooms.map((room) => [room.id, room.nightlyRate]));

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-3">
      <div>
        <h2 id={titleId} className="font-semibold text-ink">
          Seasons
        </h2>
        <p className="text-sm text-ink-soft">
          Nights with prices of their own: high season, holidays, festivals.
          A room without a season price keeps its usual one.
        </p>
      </div>

      {prices.seasons.length === 0 ? (
        <div className="flex flex-col items-start gap-3 rounded-2xl border border-dashed border-sand-deep bg-porcelain/60 p-5">
          <p className="text-sm leading-relaxed text-ink-soft">
            No seasons yet. Every night uses the usual price.
          </p>
          {isOwner && <SmallButton onClick={onAdd}>Add a season</SmallButton>}
        </div>
      ) : (
        <ul className="flex flex-col gap-3">
          {prices.seasons.map((season) => {
            const state =
              season.end <= today ? "over" : season.start <= today ? "now" : "coming";
            return (
              <li
                key={season.id}
                data-season={season.name}
                className={`rounded-2xl border bg-porcelain p-5 ${
                  state === "now" ? "border-lagoon/50 shadow-sm" : "border-sand-deep"
                } ${state === "over" ? "opacity-70" : ""}`}
              >
                <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold text-ink break-anywhere">{season.name}</p>
                    <p className="text-sm text-ink-soft">
                      {seasonRange(season)} · {nightsText(season.nights)}
                    </p>
                  </div>
                  <span
                    className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
                      state === "now"
                        ? "bg-lagoon/12 text-lagoon"
                        : state === "coming"
                          ? "bg-sand-soft text-ink"
                          : "bg-ink/8 text-ink-soft"
                    }`}
                  >
                    {state === "now" ? "On now" : state === "coming" ? "Coming" : "Over"}
                  </span>
                </div>

                <dl className="mt-4 grid grid-cols-[minmax(0,1fr)_auto_auto] items-baseline gap-x-4 gap-y-2 text-sm">
                  {prices.rooms.map((room) => {
                    const own = season.rates.find((rate) => rate.roomId === room.id);
                    const change = own ? changeAgainst(usual.get(room.id) ?? null, own.amount) : null;
                    return (
                      <div key={room.id} className="contents">
                        <dt className="truncate text-ink-soft" title={room.name}>
                          {room.name}
                        </dt>
                        <dd className={`text-right tabular-nums ${own ? "font-medium text-ink" : "text-ink-soft"}`}>
                          {own ? priceText(own.amount, prices.currency) : "Usual price"}
                        </dd>
                        <dd
                          className={`w-12 text-right text-xs tabular-nums ${
                            change?.startsWith("+") ? "text-lagoon" : "text-ink-soft"
                          }`}
                        >
                          {change && change !== "same" ? change : ""}
                        </dd>
                      </div>
                    );
                  })}
                </dl>

                {isOwner && confirming !== season.id && (
                  <div className="mt-4 flex gap-2 border-t border-sand-deep pt-4">
                    <SmallButton onClick={() => onEdit(season)}>Edit</SmallButton>
                    <SmallButton
                      tone="danger"
                      onClick={() => {
                        setFailure(null);
                        setConfirming(season.id);
                      }}
                    >
                      Remove
                    </SmallButton>
                  </div>
                )}
                {confirming === season.id && (
                  <div className="mt-4 rounded-xl border border-rust/25 bg-rust/5 px-4 py-3.5">
                    <p className="text-sm leading-relaxed text-ink">
                      Remove <strong className="font-semibold">{season.name}</strong>? Its
                      nights go back to the usual prices. Bills already made keep their charge.
                    </p>
                    {failure?.id === season.id && (
                      <p role="alert" className="mt-1.5 text-sm font-medium text-rust">
                        {failure.text}
                      </p>
                    )}
                    <div className="mt-3 flex gap-2">
                      <SmallButton tone="danger" pending={removing} onClick={() => void remove(season)}>
                        Remove season
                      </SmallButton>
                      <SmallButton disabled={removing} onClick={() => setConfirming(null)}>
                        Keep
                      </SmallButton>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function SeasonSheet({
  businessId,
  prices,
  season,
  today,
  onClose,
  onSaved,
}: {
  businessId: string;
  prices: RoomPrices;
  season: RateSeason | null;
  today: string;
  onClose: () => void;
  onSaved: (prices: RoomPrices, season: RateSeason, created: boolean) => void;
}) {
  const titleId = useId();
  const formId = useId();
  const [draft, setDraft] = useState<SeasonDraft>(() => ({
    name: season?.name ?? "",
    first: season?.start ?? today,
    last: season ? addDays(season.end, -1) : addDays(today, 6),
    rates: Object.fromEntries(
      prices.rooms.map((room) => [
        room.id,
        amountInput(season?.rates.find((rate) => rate.roomId === room.id)?.amount ?? null),
      ]),
    ),
  }));
  const [percent, setPercent] = useState("20");
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [refusal, setRefusal] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const nights = nightsOf(draft);
  const anyUsual = prices.rooms.some((room) => room.nightlyRate !== null);
  const percentValue = Number(percent);
  const percentOk = percent.trim() !== "" && Number.isFinite(percentValue) && percentValue > -100 && percentValue <= 500;

  function set<K extends keyof SeasonDraft>(key: K, value: SeasonDraft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
    setProblems((current) => without(current, key));
    setRefusal(null);
  }

  function fillFromUsual() {
    if (!percentOk) return;
    setDraft((current) => ({
      ...current,
      rates: Object.fromEntries(
        prices.rooms.map((room) => [
          room.id,
          room.nightlyRate === null
            ? current.rates[room.id] ?? ""
            : amountInput(adjustBy(room.nightlyRate, percentValue)),
        ]),
      ),
    }));
    setProblems((current) =>
      Object.fromEntries(Object.entries(current).filter(([key]) => !key.startsWith("room:") && key !== "rates")),
    );
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (saving) return;
    const found = seasonProblems(draft);
    setProblems(found);
    setRefusal(null);
    if (Object.keys(found).length > 0) {
      const first = Object.keys(found)[0];
      document
        .getElementById(first.startsWith("room:") ? `${formId}-${first.slice(5)}` : `${formId}-${first}`)
        ?.focus();
      return;
    }
    setSaving(true);
    const body = seasonBody(draft);
    const result = season
      ? await api.updateRateSeason(businessId, season.id, body)
      : await api.createRateSeason(businessId, body);
    setSaving(false);
    if (result.ok) {
      onSaved(result.data.prices, result.data.season, season === null);
      return;
    }
    const failed = result as ApiFailure;
    const fields = errorsFrom(failed.detail);
    if (failed.status === 400 && fields) {
      setProblems(fields as Record<string, string>);
      return;
    }
    const match = /^(name|start|end|rates): (.+)$/.exec(failed.error ?? "");
    if (failed.status === 400 && match) {
      const key = match[1] === "start" ? "first" : match[1] === "end" ? "last" : match[1];
      setProblems({ [key]: `${match[2][0].toUpperCase()}${match[2].slice(1)}.` });
      return;
    }
    setRefusal(friendly(failed, "save-season"));
  }

  return (
    <Sheet
      eyebrow={season ? "Edit season" : "New season"}
      title={season ? season.name : "Add a season"}
      titleId={titleId}
      onClose={onClose}
      width="max-w-lg"
    >
      <form noValidate onSubmit={(event) => void save(event)} className="flex flex-1 flex-col overflow-hidden">
        <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {refusal && (
            <Notice tone="error" title="The season was not saved">
              {refusal}
            </Notice>
          )}

          <Field
            id={`${formId}-name`}
            label="Name"
            placeholder="High season"
            value={draft.name}
            maxLength={60}
            error={problems.name}
            onChange={(event) => set("name", event.target.value)}
          />

          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              id={`${formId}-first`}
              label="First night"
              type="date"
              value={draft.first}
              error={problems.first}
              onChange={(event) => {
                const next = event.target.value;
                set("first", next);
                if (isIsoDate(next) && isIsoDate(draft.last) && draft.last < next) set("last", next);
              }}
            />
            <Field
              id={`${formId}-last`}
              label="Last night"
              type="date"
              value={draft.last}
              min={isIsoDate(draft.first) ? draft.first : undefined}
              error={problems.last}
              hint={nights > 0 && !problems.last ? `${nightsText(nights)}, guests leaving ${formatStayDate(addDays(draft.last, 1), { year: false })} at the latest` : undefined}
              onChange={(event) => set("last", event.target.value)}
            />
          </div>

          <fieldset id={`${formId}-rates`} tabIndex={-1} className="outline-none">
            <legend className="text-sm font-medium text-ink">
              Price a night in this season
            </legend>
            <p className="mt-1 text-xs text-ink-soft">
              Leave a room empty to keep its usual price.
            </p>

            {anyUsual && (
              <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl bg-sand-soft px-3 py-2.5 text-sm">
                <label htmlFor={`${formId}-percent`} className="text-ink">
                  Usual prices
                </label>
                <div className="relative w-24">
                  <input
                    id={`${formId}-percent`}
                    inputMode="numeric"
                    value={percent}
                    onChange={(event) => setPercent(event.target.value)}
                    className="w-full rounded-lg border border-sand-deep bg-porcelain py-1.5 pr-7 pl-2.5 text-right text-sm tabular-nums outline-none focus-visible:border-lagoon focus-visible:ring-2 focus-visible:ring-lagoon/40"
                  />
                  <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-2.5 flex items-center text-xs text-ink-soft">
                    %
                  </span>
                </div>
                <SmallButton disabled={!percentOk} onClick={fillFromUsual}>
                  Fill in
                </SmallButton>
                <span className="w-full text-xs text-ink-soft sm:w-auto">
                  {percentOk
                    ? `Every room’s usual price ${percentValue >= 0 ? "+" : "−"}${Math.abs(percentValue)}%`
                    : "A percentage, like 20 or -10"}
                </span>
              </div>
            )}

            {problems.rates && (
              <p role="alert" className="mt-2 text-sm font-medium text-rust">
                {problems.rates}
              </p>
            )}

            <ul className="mt-3 flex flex-col gap-3">
              {prices.rooms.map((room) => {
                const error = problems[`room:${room.id}`];
                const typed = draft.rates[room.id] ?? "";
                const amount = parseAmount(typed);
                const change = changeAgainst(room.nightlyRate, amount);
                return (
                  <li key={room.id} className="flex flex-col gap-1">
                    <div className="flex items-center gap-3">
                      <label htmlFor={`${formId}-${room.id}`} className="min-w-0 flex-1 text-sm text-ink break-anywhere">
                        {room.name}
                        <span className="block text-xs text-ink-soft">
                          Usual {room.nightlyRate === null ? "not set" : priceText(room.nightlyRate, prices.currency)}
                          {change && change !== "same" && typed.trim() ? ` · ${change}` : ""}
                        </span>
                      </label>
                      <div className="relative w-40 shrink-0">
                        <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-xs font-semibold text-ink-soft">
                          {prices.currency}
                        </span>
                        <input
                          id={`${formId}-${room.id}`}
                          inputMode="decimal"
                          autoComplete="off"
                          placeholder="Usual"
                          value={typed}
                          aria-invalid={error ? true : undefined}
                          aria-describedby={error ? `${formId}-${room.id}-error` : undefined}
                          onChange={(event) => {
                            setDraft((current) => ({
                              ...current,
                              rates: { ...current.rates, [room.id]: event.target.value },
                            }));
                            setProblems((current) => without(current, `room:${room.id}`, "rates"));
                          }}
                          className={`w-full rounded-xl border bg-porcelain py-2.5 pr-3 pl-12 text-right text-base tabular-nums outline-none placeholder:text-ink-soft/70 focus-visible:ring-2 ${
                            error
                              ? "border-rust focus-visible:ring-rust/20"
                              : "border-sand-deep focus-visible:border-lagoon focus-visible:ring-lagoon/40"
                          }`}
                        />
                      </div>
                    </div>
                    {error && (
                      <p id={`${formId}-${room.id}-error`} role="alert" className="text-sm font-medium text-rust">
                        {error}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          </fieldset>

          {season && (
            <p className="text-xs leading-relaxed text-ink-soft">
              Bills already made keep their charge. Stays booked from now on, and
              stays moved later, use the new prices.
            </p>
          )}
        </div>

        <div className="flex flex-col-reverse gap-2 border-t border-sand-deep bg-porcelain px-6 py-4 sm:flex-row sm:justify-end">
          <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" pending={saving} pendingLabel="Saving…">
            {season ? "Save season" : "Add season"}
          </Button>
        </div>
      </form>
    </Sheet>
  );
}

// ---------------------------------------------------------------------------
// Price check
// ---------------------------------------------------------------------------

/** "What would a stay cost?" - the desk's answer on the phone to a guest. */
function PriceCheck({
  businessId,
  prices,
  today,
}: {
  businessId: string;
  prices: RoomPrices;
  today: string;
}) {
  const formId = useId();
  const [roomId, setRoomId] = useState(prices.rooms[0]?.id ?? "");
  const [arrival, setArrival] = useState(today);
  const [departure, setDeparture] = useState(addDays(today, 3));
  const [answer, setAnswer] = useState<
    { key: string; quote: StayQuote } | { key: string; failure: string } | null
  >(null);
  const sequence = useRef(0);

  const valid = Boolean(roomId) && isIsoDate(arrival) && isIsoDate(departure) && departure > arrival;
  // The prices object changes on every save, so a new answer is fetched then.
  const key = `${roomId}/${arrival}/${departure}/${JSON.stringify(prices)}`;

  useEffect(() => {
    if (!valid) return;
    const id = ++sequence.current;
    const timer = window.setTimeout(() => {
      void api.priceQuote(businessId, roomId, arrival, departure).then((result) => {
        if (id !== sequence.current) return;
        setAnswer(
          result.ok
            ? { key, quote: result.data.quote }
            : { key, failure: friendly(result as ApiFailure, "price-quote") },
        );
      });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [businessId, roomId, arrival, departure, valid, key]);

  const current = answer && answer.key === key ? answer : null;

  return (
    <section aria-labelledby={`${formId}-title`} className="flex flex-col gap-3">
      <div>
        <h2 id={`${formId}-title`} className="font-semibold text-ink">
          Price a stay
        </h2>
        <p className="text-sm text-ink-soft">
          What a guest would pay for the room, night by night.
        </p>
      </div>
      <div className="flex flex-col gap-4 rounded-2xl border border-sand-deep bg-porcelain p-5">
        <SelectField
          id={`${formId}-room`}
          label="Room"
          value={roomId}
          options={prices.rooms.map((room) => ({ value: room.id, label: room.name }))}
          onChange={(event) => setRoomId(event.target.value)}
        />
        <div className="grid grid-cols-2 gap-3">
          <Field
            id={`${formId}-arrival`}
            label="Arrival"
            type="date"
            value={arrival}
            onChange={(event) => {
              const next = event.target.value;
              setArrival(next);
              if (isIsoDate(next) && departure <= next) setDeparture(addDays(next, 1));
            }}
          />
          <Field
            id={`${formId}-departure`}
            label="Departure"
            type="date"
            value={departure}
            min={isIsoDate(arrival) ? addDays(arrival, 1) : undefined}
            onChange={(event) => setDeparture(event.target.value)}
          />
        </div>

        <div aria-live="polite" data-price-check="" className="min-h-16 rounded-xl bg-sand-soft/70 px-4 py-3">
          {!valid ? (
            <p className="text-sm text-ink-soft">Choose a room and the dates.</p>
          ) : !current ? (
            <p className="text-sm text-ink-soft">Working it out…</p>
          ) : "failure" in current ? (
            <p className="text-sm font-medium text-rust">{current.failure}</p>
          ) : (
            <QuoteLines quote={current.quote} />
          )}
        </div>
      </div>
    </section>
  );
}
