"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Suspense,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  EmptyState,
  LoadFailure,
  Notice,
  PageHeader,
  SmallButton,
  Spinner,
} from "../../../components/ui";
import { hasRooms, useWorkspace } from "../../../components/workspace";
import { api, type MonthReport, type PaymentMethod } from "@/lib/api";
import { METHOD_LABEL } from "@/lib/billing";
import { friendly, kindOf, sourceLabel, type ApiFailure } from "@/lib/messages";
import {
  compactRupees,
  countTicks,
  dayLabel,
  deltaOf,
  formatRupees,
  monthLabel,
  monthName,
  percent,
  phaseText,
  readMonth,
  reportCsv,
  shiftMonth,
  shortMonth,
  staysText,
  unpricedText,
  type Delta,
} from "@/lib/reports";

/**
 * Reports: one month of the villa in figures, for the Owner.
 *
 * Read top to bottom the way an owner asks: how full were we, what did we
 * earn, where did the guests come from, which rooms work hardest, and what
 * money came in. Every figure is beside the month before, every chart has a
 * table, and the whole month downloads as a CSV for the accountant.
 *
 * The month lives in the address (`?month=2026-11`), so Back, a bookmark and
 * a link sent to a partner all open the same month.
 */

/** Rooms sold: the villa's lagoon, one step lighter so it reads as a mark. */
const SOLD = "#00826f";
/** Off sale: a neutral, deliberately quiet - it is "nothing to sell". */
const OFF = "#c9bfa8";

type Load =
  | { kind: "loading" }
  | { kind: "failed"; message: string; retryable: boolean }
  | { kind: "ready"; report: MonthReport };

export default function ReportsPage() {
  return (
    <Suspense fallback={<Spinner label="Loading the report…" />}>
      <Reports />
    </Suspense>
  );
}

function Reports() {
  const { businessId, business, role } = useWorkspace();
  const villa = hasRooms(business.type);
  const owner = role === "OWNER";
  const params = useSearchParams();
  const router = useRouter();
  const month = readMonth(params.get("month"));

  const [load, setLoad] = useState<Load>({ kind: "loading" });
  /** True while another month is on its way; the last one stays on screen. */
  const [switching, setSwitching] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!villa || !owner) return;
    let live = true;
    void api.report(businessId, month ?? undefined).then((result) => {
      if (!live) return;
      setSwitching(false);
      if (result.ok) {
        setLoad({ kind: "ready", report: result.data });
      } else {
        const failure = result as ApiFailure;
        setLoad({
          kind: "failed",
          message: friendly(failure, "reports"),
          retryable: kindOf(failure) !== "denied",
        });
      }
    });
    return () => {
      live = false;
    };
  }, [businessId, month, attempt, villa, owner]);

  const go = useCallback(
    (next: string | null) => {
      setSwitching(true);
      router.push(next ? `?month=${next}` : "?", { scroll: false });
    },
    [router],
  );

  if (!villa) {
    return (
      <Frame>
        <EmptyState title="Reports are for a villa">
          This workspace has no rooms, so there are no nights or room takings to report on.
        </EmptyState>
      </Frame>
    );
  }
  if (!owner) {
    return (
      <Frame>
        <EmptyState title="Reports are for the owner">
          The villa’s takings are the owner’s to see. Ask them if you need a figure.
        </EmptyState>
      </Frame>
    );
  }

  if (load.kind === "loading") return <Frame><Spinner label="Adding up the month…" /></Frame>;
  if (load.kind === "failed") {
    return (
      <Frame>
        <LoadFailure
          title="The report did not load"
          onRetry={
            load.retryable
              ? () => {
                  setLoad({ kind: "loading" });
                  setAttempt((n) => n + 1);
                }
              : undefined
          }
        >
          {load.message}
        </LoadFailure>
      </Frame>
    );
  }

  const report = load.report;
  return (
    <ReportView
      report={report}
      businessId={businessId}
      businessName={business.displayName}
      switching={switching}
      onMonth={(next) => go(next)}
      onThisMonth={() => go(null)}
    />
  );
}

function Frame({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Reports"
        hint="How full the villa was, what it earned and where the guests came from."
        action={action}
      />
      {children}
    </div>
  );
}

function ReportView({
  report,
  businessId,
  businessName,
  switching,
  onMonth,
  onThisMonth,
}: {
  report: MonthReport;
  businessId: string;
  businessName: string;
  switching: boolean;
  onMonth: (month: string) => void;
  onThisMonth: () => void;
}) {
  const before = report.previous.month;
  const short = unpricedText(report);
  const anything =
    report.occupancy.soldNights > 0 ||
    report.revenue.total > 0 ||
    report.payments.total > 0 ||
    report.occupancy.blockedNights > 0;

  const download = () => {
    const blob = new Blob([reportCsv(report)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const name = businessName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "villa";
    link.href = url;
    link.download = `${name}-report-${report.month}.csv`;
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <Frame
      action={
        <SmallButton onClick={download} aria-label={`Download ${monthLabel(report.month)} as a spreadsheet (CSV)`}>
          <DownloadIcon />
          Download CSV
        </SmallButton>
      }
    >
      {/* The one filter row: the month scopes everything below it. */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <MonthPicker
          month={report.month}
          current={report.phase === "current"}
          onMonth={onMonth}
          onThisMonth={onThisMonth}
          busy={switching}
        />
        <p className="text-sm text-ink-soft" data-phase={report.phase}>
          {phaseText(report)}
        </p>
      </div>

      <div
        className={`space-y-6 transition-opacity ${switching ? "opacity-55" : ""}`}
        aria-busy={switching || undefined}
        data-report={report.month}
      >
        {short && (
          <Notice title="Room revenue is short">
            {short}{" "}
            {report.revenue.unpriced.needRate > 0 ? (
              <>
                Set the dollar rate on{" "}
                <Link className="font-medium text-lagoon underline" href={`/app/${businessId}/menu`}>
                  Menu &amp; rates
                </Link>
                {report.revenue.unpriced.needRate < report.revenue.unpriced.stays && (
                  <>
                    , and add the missing charges on each stay’s bill from{" "}
                    <Link className="font-medium text-lagoon underline" href={`/app/${businessId}/bookings`}>
                      Bookings
                    </Link>
                  </>
                )}
                .
              </>
            ) : (
              <>
                Add the charge on each stay’s bill from{" "}
                <Link className="font-medium text-lagoon underline" href={`/app/${businessId}/bookings`}>
                  Bookings
                </Link>
                .
              </>
            )}
          </Notice>
        )}

        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label={`${monthLabel(report.month)} in figures`}>
          <StatTile
            id="occupancy"
            label="Occupancy"
            value={percent(report.occupancy.rate)}
            detail={`${report.occupancy.soldNights.toLocaleString("en-US")} of ${report.occupancy.sellableNights.toLocaleString("en-US")} nights sold`}
            delta={deltaOf(report.occupancy.rate, report.previous.occupancy, "points", before)}
            before={before}
          />
          <StatTile
            id="revenue"
            label="Revenue"
            value={formatRupees(report.revenue.total)}
            detail={`Rooms ${compactRupees(report.revenue.room)} · Extras ${compactRupees(report.revenue.extras)}`}
            delta={deltaOf(report.revenue.total, report.previous.total, "percent", before)}
            before={before}
          />
          <StatTile
            id="adr"
            label="Average nightly rate"
            hint="Room revenue over nights sold (ADR)"
            value={report.revenue.adr === null ? "—" : formatRupees(report.revenue.adr)}
            detail={report.revenue.adr === null ? "No priced nights yet" : "What a sold night earned"}
            delta={deltaOf(report.revenue.adr, report.previous.adr, "percent", before)}
            before={before}
          />
          <StatTile
            id="revpar"
            label="Revenue per room night"
            hint="Room revenue over every night that could be sold (RevPAR)"
            value={report.revenue.revpar === null ? "—" : formatRupees(report.revenue.revpar)}
            detail="Counting the empty nights too"
            delta={deltaOf(report.revenue.revpar, report.previous.revpar, "percent", before)}
            before={before}
          />
        </dl>

        <Panel
          title="Rooms sold each night"
          hint={`${staysText(report)}. ${report.rooms} ${report.rooms === 1 ? "room" : "rooms"}.`}
        >
          <NightlyChart report={report} />
        </Panel>

        {!anything && (
          <EmptyState title={`Nothing booked in ${monthName(report.month)}`}>
            {report.phase === "future"
              ? "No nights are booked for this month yet. The figures fill in as bookings come."
              : "No nights were sold and no money was taken this month."}
          </EmptyState>
        )}

        <div className="grid gap-6 xl:grid-cols-2">
          <Panel title="Where the nights came from" hint="Share of nights sold, and the room revenue each brought.">
            <Sources report={report} />
          </Panel>
          <Panel title="Money" hint="Revenue counts the nights of this month; money received is what came in this month, for any stay.">
            <Money report={report} />
          </Panel>
        </div>

        <Panel title="Rooms" hint="How full each room was, and what it earned.">
          <Rooms report={report} />
        </Panel>

        <p className="text-xs leading-relaxed text-ink-soft">
          Nights count in the month they are slept in, and a stay’s room charge is split across its nights.
          Dollar charges are in rupees at the rate their bill was finalised at
          {report.rate !== null ? ", or today’s rate while the bill is open" : ""}. Channel-collected room
          charges count as revenue. Cancelled stays count nothing.
        </p>
      </div>
    </Frame>
  );
}

/* ------------------------------------------------------------------ */

function MonthPicker({
  month,
  current,
  busy,
  onMonth,
  onThisMonth,
}: {
  month: string;
  current: boolean;
  busy: boolean;
  onMonth: (month: string) => void;
  onThisMonth: () => void;
}) {
  const previous = shiftMonth(month, -1);
  const next = shiftMonth(month, 1);
  const arrow =
    "inline-flex size-11 items-center justify-center rounded-lg border border-sand-deep bg-porcelain text-ink transition-colors hover:bg-sand-soft focus-ring disabled:opacity-50";
  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Month">
      <button
        type="button"
        className={arrow}
        onClick={() => onMonth(previous)}
        disabled={previous < "2000-01"}
        aria-label={`Previous month, ${monthLabel(previous)}`}
      >
        <Chevron left />
      </button>
      <h2
        className="min-w-[10.5rem] text-center text-lg font-semibold text-ink"
        aria-live="polite"
        data-month-label
      >
        {monthLabel(month)}
        {busy && <span className="sr-only"> (loading)</span>}
      </h2>
      <button
        type="button"
        className={arrow}
        onClick={() => onMonth(next)}
        disabled={next > "2100-12"}
        aria-label={`Next month, ${monthLabel(next)}`}
      >
        <Chevron />
      </button>
      {!current && (
        <SmallButton onClick={onThisMonth} data-this-month>
          This month
        </SmallButton>
      )}
    </div>
  );
}

function StatTile({
  id,
  label,
  hint,
  value,
  detail,
  delta,
  before,
}: {
  id: string;
  label: string;
  hint?: string;
  value: string;
  detail: string;
  delta: Delta | null;
  before: string;
}) {
  const tone =
    delta?.direction === "up" ? "text-lagoon" : delta?.direction === "down" ? "text-rust" : "text-ink-soft";
  return (
    <div className="rounded-2xl border border-sand-deep/70 bg-porcelain p-5" data-stat={id}>
      <dt className="text-sm text-ink-soft" title={hint}>
        {label}
      </dt>
      <dd className="mt-2 text-[1.75rem] leading-tight font-semibold tracking-[-0.01em] text-ink break-anywhere">
        {value}
      </dd>
      <dd className="mt-1 text-sm text-ink-soft">{detail}</dd>
      <dd className="mt-3 flex items-center gap-1.5 text-sm" data-delta={delta?.direction ?? "none"}>
        {delta ? (
          <>
            <span className={`inline-flex items-center gap-1 font-medium ${tone}`}>
              <Trend direction={delta.direction} />
              <span aria-hidden="true">{delta.text}</span>
              <span className="sr-only">{delta.spoken}</span>
            </span>
            <span className="text-ink-soft" aria-hidden="true">
              vs {shortMonth(before)}
            </span>
          </>
        ) : (
          <span className="text-ink-soft">Nothing in {monthName(before)} to compare</span>
        )}
      </dd>
    </div>
  );
}

function Panel({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className="rounded-2xl border border-sand-deep/70 bg-porcelain p-5 shadow-[0_1px_2px_rgba(21,41,44,0.04)] sm:p-6"
    >
      <h2 id={id} className="text-base leading-tight font-semibold text-ink">
        {title}
      </h2>
      {hint && <p className="mt-1.5 text-sm text-ink-soft">{hint}</p>}
      <div className="mt-5">{children}</div>
    </section>
  );
}

/* ------------------------------------------------------------------ */

const PLOT_HEIGHT = 180;
const AXIS_BAND = 30;
const GUTTER = 30;

/** A column segment, rounded at the top when it is the top one. */
function segment(x: number, y: number, width: number, height: number, roundTop: boolean): string {
  if (height <= 0) return "";
  const r = roundTop ? Math.min(4, width / 2, height) : 0;
  return [
    `M${x},${y + height}`,
    `V${y + r}`,
    r ? `Q${x},${y} ${x + r},${y}` : "",
    `H${x + width - r}`,
    r ? `Q${x + width},${y} ${x + width},${y + r}` : "",
    `V${y + height}`,
    "Z",
  ].join(" ");
}

function NightlyChart({ report }: { report: MonthReport }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const tableId = useId();

  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const days = report.daily;
  const anyOff = report.occupancy.blockedNights > 0;
  const ticks = countTicks(report.rooms);
  const top = ticks[ticks.length - 1];
  const plotWidth = Math.max(width - GUTTER, 0);
  const band = days.length ? plotWidth / days.length : 0;
  const column = Math.max(Math.min(24, band - 2, band * 0.72), 1);
  const y = (value: number) => PLOT_HEIGHT - (value / top) * PLOT_HEIGHT;
  const today =
    report.phase === "current"
      ? new Intl.DateTimeFormat("en-CA", { timeZone: report.timezone }).format(new Date())
      : null;
  const todayIndex = today ? days.findIndex((d) => d.date === today) : -1;
  /** Selective day numbers: the 1st, every 5th, the last; none crowding "Today". */
  const labelled = (index: number) => {
    const day = index + 1;
    if (todayIndex >= 0 && index !== todayIndex && Math.abs(index - todayIndex) <= 2) return false;
    return day === 1 || day === days.length || (day % 5 === 0 && days.length - day >= 3);
  };

  const pick = (clientX: number) => {
    const element = box.current;
    if (!element || band === 0) return;
    const x = clientX - element.getBoundingClientRect().left - GUTTER;
    setActive(Math.min(days.length - 1, Math.max(0, Math.floor(x / band))));
  };

  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const last = days.length - 1;
    const at = active ?? 0;
    const moves: Record<string, number> = {
      ArrowRight: Math.min(last, at + 1),
      ArrowLeft: Math.max(0, at - 1),
      Home: 0,
      End: last,
    };
    if (event.key in moves) {
      event.preventDefault();
      setActive(moves[event.key]);
    } else if (event.key === "Escape") {
      setActive(null);
    }
  };

  const shown = active === null ? null : days[active];
  const tipLeft = active === null ? 0 : GUTTER + band * active + band / 2;

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        {anyOff ? (
          <ul className="flex flex-wrap gap-4 text-sm text-ink-soft" aria-label="Legend">
            <li className="flex items-center gap-2">
              <span aria-hidden="true" className="size-3 rounded-[3px]" style={{ background: SOLD }} />
              Sold
            </li>
            <li className="flex items-center gap-2">
              <span aria-hidden="true" className="size-3 rounded-[3px]" style={{ background: OFF }} />
              Off sale
            </li>
          </ul>
        ) : (
          <span />
        )}
        <button
          type="button"
          className="text-sm font-medium text-lagoon underline-offset-4 hover:underline focus-ring rounded"
          aria-expanded={table}
          aria-controls={tableId}
          onClick={() => setTable((open) => !open)}
        >
          {table ? "Hide the table" : "Show as a table"}
        </button>
      </div>

      <div
        ref={box}
        className="relative rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-lagoon/60"
        style={{ height: PLOT_HEIGHT + AXIS_BAND }}
        tabIndex={0}
        role="group"
        aria-label={`Rooms sold each night of ${monthLabel(report.month)}. Use the left and right arrow keys to read each night.`}
        onPointerMove={(event) => pick(event.clientX)}
        onPointerDown={(event) => pick(event.clientX)}
        onPointerLeave={(event) => {
          if (event.pointerType === "mouse") setActive(null);
        }}
        onFocus={() => setActive((at) => at ?? (today ? Math.max(0, days.findIndex((d) => d.date === today)) : 0))}
        onBlur={() => setActive(null)}
        onKeyDown={onKey}
        data-chart="nightly"
      >
        {width > 0 && (
          <svg width={width} height={PLOT_HEIGHT + AXIS_BAND} aria-hidden="true" className="block overflow-visible">
            {ticks.map((tick) => (
              <g key={tick}>
                <line x1={GUTTER} x2={width} y1={y(tick)} y2={y(tick)} stroke="#e6e0d1" strokeWidth={1} />
                <text
                  x={GUTTER - 8}
                  y={y(tick)}
                  dy="0.32em"
                  textAnchor="end"
                  className="fill-ink-soft text-[11px] tabular-nums"
                >
                  {tick}
                </text>
              </g>
            ))}
            {active !== null && (
              <rect
                x={GUTTER + band * active}
                y={0}
                width={band}
                height={PLOT_HEIGHT}
                className="fill-sand-soft"
              />
            )}
            {days.map((day, index) => {
              const x = GUTTER + band * index + (band - column) / 2;
              const soldTop = y(day.sold);
              const soldHeight = PLOT_HEIGHT - soldTop;
              const gap = day.sold > 0 && day.blocked > 0 ? 2 : 0;
              const offTop = y(day.sold + day.blocked);
              const offHeight = soldTop - offTop - gap;
              return (
                <g key={day.date} data-night={day.date} data-sold={day.sold} data-blocked={day.blocked}>
                  <path d={segment(x, soldTop, column, soldHeight, day.blocked === 0)} fill={SOLD} />
                  <path d={segment(x, offTop, column, offHeight, true)} fill={OFF} />
                </g>
              );
            })}
            {days.map((day, index) =>
              labelled(index) || day.date === today ? (
                <text
                  key={day.date}
                  x={GUTTER + band * index + band / 2}
                  y={PLOT_HEIGHT + 18}
                  textAnchor="middle"
                  className={`text-[11px] tabular-nums ${day.date === today ? "fill-ink font-semibold" : "fill-ink-soft"}`}
                >
                  {day.date === today ? "Today" : Number(day.date.slice(8))}
                </text>
              ) : null,
            )}
            {today && days.some((d) => d.date === today) && (
              <line
                x1={GUTTER + band * days.findIndex((d) => d.date === today) + band / 2}
                x2={GUTTER + band * days.findIndex((d) => d.date === today) + band / 2}
                y1={PLOT_HEIGHT + 2}
                y2={PLOT_HEIGHT + 6}
                stroke="#15292c"
                strokeWidth={1}
              />
            )}
          </svg>
        )}

        {shown && (
          <div
            role="status"
            className="pointer-events-none absolute top-0 z-10 w-max max-w-[14rem] -translate-x-1/2 -translate-y-[calc(100%+6px)] rounded-lg border border-sand-deep bg-porcelain px-3 py-2 text-sm shadow-[0_6px_20px_rgba(21,41,44,0.12)]"
            style={{
              left: Math.min(Math.max(tipLeft, 90), Math.max(width - 90, 90)),
            }}
            data-tooltip
          >
            <p className="text-xs text-ink-soft">{dayLabel(shown.date)}</p>
            <p className="mt-0.5 flex items-center gap-2 font-semibold text-ink">
              <span aria-hidden="true" className="h-0.5 w-3 rounded" style={{ background: SOLD }} />
              {shown.sold} of {report.rooms} sold
            </p>
            {shown.blocked > 0 && (
              <p className="flex items-center gap-2 text-ink">
                <span aria-hidden="true" className="h-0.5 w-3 rounded" style={{ background: OFF }} />
                {shown.blocked} off sale
              </p>
            )}
          </div>
        )}
      </div>

      {table && (
        <div id={tableId} className="mt-5 max-h-80 overflow-auto rounded-lg border border-sand-deep">
          <table className="w-full text-sm">
            <caption className="sr-only">Rooms sold each night of {monthLabel(report.month)}</caption>
            <thead className="sticky top-0 bg-sand-soft text-left text-ink-soft">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">Night</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Sold</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Off sale</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Free</th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {days.map((day) => (
                <tr key={day.date} className="border-t border-sand-deep/70">
                  <th scope="row" className="px-3 py-1.5 text-left font-normal text-ink">
                    {dayLabel(day.date)}
                  </th>
                  <td className="px-3 py-1.5 text-right">{day.sold}</td>
                  <td className="px-3 py-1.5 text-right">{day.blocked}</td>
                  <td className="px-3 py-1.5 text-right">{Math.max(report.rooms - day.sold - day.blocked, 0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */

function Meter({ value, label }: { value: number; label: string }) {
  return (
    <div
      className="h-2 w-full overflow-hidden rounded-full bg-lagoon/10"
      role="img"
      aria-label={label}
    >
      <div
        className="h-full rounded-full"
        style={{ width: `${Math.min(Math.max(value, 0), 1) * 100}%`, background: SOLD }}
      />
    </div>
  );
}

function Sources({ report }: { report: MonthReport }) {
  if (report.sources.length === 0) {
    return <p className="text-sm text-ink-soft">No nights sold this month.</p>;
  }
  return (
    <ul className="space-y-4" data-sources>
      {report.sources.map((source) => (
        <li key={source.source} data-source={source.source}>
          <div className="flex items-baseline justify-between gap-3">
            <span className="font-medium text-ink">{sourceLabel(source.source)}</span>
            <span className="text-sm text-ink tabular-nums">{percent(source.share)}</span>
          </div>
          <div className="mt-1.5">
            <Meter
              value={source.share}
              label={`${sourceLabel(source.source)}: ${percent(source.share)} of nights sold`}
            />
          </div>
          <p className="mt-1.5 text-sm text-ink-soft">
            {source.nights} {source.nights === 1 ? "night" : "nights"} · {source.stays}{" "}
            {source.stays === 1 ? "stay" : "stays"} · {formatRupees(source.revenue)}
          </p>
        </li>
      ))}
    </ul>
  );
}

function MoneyRow({
  label,
  value,
  strong = false,
  note,
  data,
}: {
  label: string;
  value: string;
  strong?: boolean;
  note?: string;
  data?: string;
}) {
  return (
    <div
      className={`py-2 ${strong ? "border-t border-sand-deep pt-3 font-semibold text-ink" : "text-ink"}`}
      data-money={data}
    >
      <div className="flex items-baseline justify-between gap-4">
        <dt className="min-w-0">{label}</dt>
        <dd className="shrink-0 tabular-nums">{value}</dd>
      </div>
      {note && <dd className="mt-0.5 text-xs font-normal text-ink-soft">{note}</dd>}
    </div>
  );
}

const METHODS: PaymentMethod[] = ["CASH", "CARD", "BANK_TRANSFER", "OTHER"];

function Money({ report }: { report: MonthReport }) {
  const { revenue, payments } = report;
  return (
    <div className="grid gap-6 sm:grid-cols-2">
      <div>
        <h3 className="text-sm font-semibold text-ink-soft">Revenue</h3>
        <dl className="mt-2">
          <MoneyRow
            label="Rooms"
            value={formatRupees(revenue.room)}
            note={
              revenue.collectedByChannel > 0
                ? `${formatRupees(revenue.collectedByVilla)} at the villa · ${formatRupees(revenue.collectedByChannel)} by channels`
                : undefined
            }
            data="room"
          />
          <MoneyRow label="Extras" value={formatRupees(revenue.extras)} data="extras" />
          <MoneyRow label="Total" value={formatRupees(revenue.total)} strong data="total" />
        </dl>
      </div>
      <div>
        <h3 className="text-sm font-semibold text-ink-soft">Money received</h3>
        <dl className="mt-2">
          {METHODS.filter((method) => payments.byMethod[method] > 0 || method === "CASH").map((method) => (
            <MoneyRow
              key={method}
              label={METHOD_LABEL[method]}
              value={formatRupees(payments.byMethod[method])}
              data={`paid-${method}`}
            />
          ))}
          <MoneyRow label="Total received" value={formatRupees(payments.total)} strong data="paid" />
        </dl>
      </div>
    </div>
  );
}

function Rooms({ report }: { report: MonthReport }) {
  if (report.byRoom.length === 0) {
    return <p className="text-sm text-ink-soft">This villa has no rooms yet.</p>;
  }
  return (
    <>
      {/* A phone: one room a row, nothing to scroll sideways. */}
      <ul className="space-y-4 sm:hidden" data-rooms-list>
        {report.byRoom.map((room) => (
          <li key={room.id} className="border-t border-sand-deep/70 pt-4 first:border-t-0 first:pt-0" data-room-card={room.name}>
            <div className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 font-medium text-ink break-anywhere">{room.name}</span>
              <span className="shrink-0 text-sm text-ink tabular-nums">{percent(room.occupancy)}</span>
            </div>
            <div className="mt-1.5">
              <Meter value={room.occupancy ?? 0} label={`${room.name}: ${percent(room.occupancy)} occupied`} />
            </div>
            <p className="mt-1.5 text-sm text-ink-soft">
              {room.soldNights} {room.soldNights === 1 ? "night" : "nights"} sold
              {room.blockedNights > 0 ? ` · ${room.blockedNights} off sale` : ""} · {formatRupees(room.revenue)}
            </p>
          </li>
        ))}
      </ul>
    <div className="-mx-1 hidden overflow-x-auto px-1 sm:block">
      <table className="w-full min-w-[36rem] text-sm" data-rooms>
        <caption className="sr-only">Each room in {monthLabel(report.month)}</caption>
        <thead className="text-left text-ink-soft">
          <tr>
            <th scope="col" className="pb-2 font-medium">Room</th>
            <th scope="col" className="w-[38%] pb-2 font-medium">Occupancy</th>
            <th scope="col" className="pb-2 text-right font-medium">Nights sold</th>
            <th scope="col" className="pb-2 text-right font-medium">Off sale</th>
            <th scope="col" className="pb-2 text-right font-medium">Revenue</th>
          </tr>
        </thead>
        <tbody className="tabular-nums">
          {report.byRoom.map((room) => (
            <tr key={room.id} className="border-t border-sand-deep/70" data-room={room.name}>
              <th scope="row" className="py-3 pr-3 text-left font-medium text-ink break-anywhere">
                {room.name}
              </th>
              <td className="py-3 pr-4">
                <div className="flex items-center gap-3">
                  <div className="flex-1">
                    <Meter value={room.occupancy ?? 0} label={`${room.name}: ${percent(room.occupancy)} occupied`} />
                  </div>
                  <span className="w-10 text-right text-ink">{percent(room.occupancy)}</span>
                </div>
              </td>
              <td className="py-3 text-right text-ink">{room.soldNights}</td>
              <td className="py-3 text-right text-ink-soft">{room.blockedNights || "—"}</td>
              <td className="py-3 text-right text-ink">{formatRupees(room.revenue)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    </>
  );
}

/* ------------------------------------------------------------------ */

function Chevron({ left = false }: { left?: boolean }) {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true" className="size-4" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
      <path d={left ? "M12.5 4.5 7 10l5.5 5.5" : "M7.5 4.5 13 10l-5.5 5.5"} />
    </svg>
  );
}

function Trend({ direction }: { direction: Delta["direction"] }) {
  return (
    <svg viewBox="0 0 12 12" aria-hidden="true" className="size-3" fill="currentColor">
      {direction === "up" && <path d="M6 2.5 10.5 9h-9z" />}
      {direction === "down" && <path d="M6 9.5 1.5 3h9z" />}
      {direction === "flat" && <path d="M2 5.25h8v1.5H2z" />}
    </svg>
  );
}

function DownloadIcon() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true" className="size-4" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round">
      <path d="M10 3.5v9M6.2 9 10 12.8 13.8 9M4 15.5h12" />
    </svg>
  );
}
