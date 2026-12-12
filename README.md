# SeranDesk

SeranDesk is the staff desk for independent villas and restaurants. The first
customer is **YARA RETREAT** in Hiriketiya, Sri Lanka — a customer name, not a
hardcoded tenant. A second business can be onboarded from the sign-up screen.

This milestone covers **accounts, businesses, teams, rooms, manual bookings,
booking cancellation, iCal channel sync, guest check-in and check-out,
a room timeline calendar, WhatsApp guest messages and guest bills**. POS and subscriptions come later.

## What is in here

| Folder | What it is |
| --- | --- |
| `apps/web` | The screens staff see. Next.js 16 + Tailwind CSS 4. |
| `apps/api` | The backend. NestJS 12 + Prisma. All authorization lives here. |
| `apps/api/prisma` | Schema, migrations, seed, and the operator scripts. |
| `apps/api/test` | Integration tests, run against an isolated Neon branch. |
| `neon.ts` | Neon service configuration, read by `neon deploy`. |

Ports: web `3000`, API `4000`.

## Database branches

The database is **Neon** (hosted PostgreSQL), project `SeranDesk`. Three
branches, kept apart on purpose:

| Branch | Used by | Notes |
| --- | --- | --- |
| `production` | nothing yet | **Untouched.** No migration has been applied to it. |
| `development` | your local app | What `.env.local` points at. |
| `test` | integration tests | Truncated and re-migrated by the test runner. |

Migrations are additive: the accounts migration only adds tables and adds
columns with defaults, so existing rows survive it.

## Start it on Windows

Open **PowerShell** and run one command:

```powershell
cd "e:\Personal projects\serandesk"
npm run dev
```

That starts the API and the screens together, labelled `[api]` and `[web]`.
Then open <http://localhost:3000>. Press `Ctrl+C` once to stop both.

To watch them separately, use two windows: `npm run dev:api` and
`npm run dev:web`.

## First-time setup

Only needed on a new machine, or after deleting `node_modules`:

```powershell
cd "e:\Personal projects\serandesk"
npm install
neon env pull
npm run db:deploy
npm run db:seed
npm run db:verify
```

> **On Windows:** stop the API (`Ctrl+C`) before running `npm install`. While
> the API is running it holds Prisma's database engine file open, and the
> install fails with an `EPERM ... rename` error.

## Deploying

[DEPLOY.md](DEPLOY.md) walks through a free deployment: Neon `production`,
the API on Render (`render.yaml`), the staff screens on Vercel, and real email
through Gmail SMTP.

## Email in development

**No email is delivered to a real mailbox.** There are no mail credentials in
this project. Verification, password-reset and invitation links are captured
locally instead, and you read them in one of two places:

- the local inbox: <http://localhost:4000/api/dev/mail>
- or the files written to `apps/api/.mail-preview/`

The API log also prints each link as it is created. This is a development aid
and is **not** evidence that email delivery works. Real delivery is
`MAIL_TRANSPORT=brevo` with `BREVO_API_KEY` and `MAIL_FROM` (or `smtp` with the
`SMTP_*` settings, where the host allows SMTP): see
[DEPLOY.md](DEPLOY.md).

## Trying the three journeys

### Owner

1. Open <http://localhost:3000> and choose **Create an account**.
2. Open the local inbox, follow the confirmation link.
   Business creation is refused until the address is confirmed.
3. Give the business a name and pick **Villa** or **Restaurant**.
4. From the workspace, choose **Manage team** and invite a receptionist, or
   someone from housekeeping.

### Reception

1. Copy the invitation link from the local inbox and open it.
2. Create an account **with the invited address**, confirm it, and accept.
   You land straight in the inviting business — never on business creation.
3. Reception sees the business name and its role, and nothing about the team.
   Housekeeping lands on the housekeeping board, and sees nothing else.

An account signed in with a different address sees the invited address named,
and a button to switch accounts.

### Platform Super Admin

The privilege is granted only from a terminal, never by registration,
onboarding or an invitation. The account must already exist and be confirmed:

```powershell
npm run admin:grant --workspace @serandesk/api -- you@example.com
npm run admin:revoke --workspace @serandesk/api -- you@example.com
```

Then open <http://localhost:3000/platform> to list businesses and suspend or
activate them. Suspension blocks access for everyone in that business,
including people already signed in, on their next request.

A Super Admin cannot open a customer workspace. Platform administration is
deliberately separate from customer data.

## All commands

Run these from the project root.

| Command | What it does |
| --- | --- |
| `npm install` | Installs dependencies for both apps |
| `npm run dev` | Starts the API and the screens together |
| `npm run dev:api` / `npm run dev:web` | Starts one of them |
| `npm run build` | Builds both apps for production |
| `npm run lint` | Lints both apps |
| `npm run test` | Unit tests (none yet) |
| `npm run test:integration` | Migrates the test branch, then runs the integration tests |
| `neon env pull` | Refreshes the database credentials in `.env.local` |
| `npm run db:deploy` | Applies migrations to the development branch |
| `npm run db:migrate` | Creates a new migration after a schema change |
| `npm run db:status` | Shows which migrations have been applied |
| `npm run db:studio` | Opens a browser table viewer |
| `npm run db:seed` | Writes the YARA RETREAT property record |
| `npm run db:verify` | Proves the database connection with a real read and write |

## Accounts, roles and access

**Identity** is `@nestjs/authentication` (first-party Nest), with server-side
cookie sessions in PostgreSQL, scrypt password hashing, and its email
verification and password reset flows. Sessions, users and memberships all live
in one database, so a business and its founding owner are created in a single
transaction.

**Authorization** is `@nestjs/authorization` policy classes, enforced in the
API on every protected request:

| Role | Level | May |
| --- | --- | --- |
| Platform Super Admin | platform | List businesses, suspend and activate them |
| Owner | business | Everything Reception may, plus manage the team, add rooms, set up channel calendars, read the reports, read the activity log and record past stays |
| Reception | business | Enter the workspace, see the business name and role, read the rooms, and take, read and cancel bookings |
| Housekeeping | business | Enter a villa's workspace, read the rooms, and read and move rooms along the housekeeping board. Nothing about guests: no bookings, bills, messages or prices |

Rules that the API enforces, not the interface:

- A business id in a URL is an argument, never a credential. Every
  business-scoped request loads the caller's membership from the database.
- Because membership is resolved per request, **removing a member or suspending
  a business takes effect on the member's next request**, from an
  already-open session.
- A non-member gets the same answer for a business that exists and one that
  does not, so tenant ids cannot be probed.
- The last active Owner of a business cannot be removed.
- A room belongs to a property, and the property is checked against the
  caller's business on every rooms request: being a member of one business
  does not make another business's property reachable by naming its id.
- A room name is unique within its property, compared without regard to case
  and after trimming, and the rule is a database index rather than only an
  application check - so two concurrent submissions of the same name cannot
  both stand. Two different properties may each have a "Room 01".
- Rooms belong to villa properties. A restaurant workspace is not offered the
  section and the API has no rooms on a restaurant property.
- A villa workspace that has no property row yet - every business onboarded
  before business creation started writing one - is not a dead end. Its
  property is created together with its first room, in one transaction, when
  the owner saves. Reading the screen never writes: a workspace with no
  property reports `property: null` and an empty list.
- The property is found through its `business_id` relationship, never by
  matching a name, and is written through the unique key
  (`business_id`, `slug`), so two concurrent saves produce one property and
  not two.
- A booking belongs to a room, and the room is checked against the caller's
  business on every bookings request: being a member of one business does not
  make another business's room bookable by naming its id.
- A stay is two **calendar dates** in the property's own time zone
  (`Asia/Colombo` for the pilot), held in `DATE` columns and never as instants,
  so no server or browser time zone can move a guest to another day.
- The dates are half-open: a booking from 1 to 3 December occupies the nights
  of the 1st and the 2nd, and the next guest may arrive on the 3rd. That is
  the database's own definition - the stay is stored as the range
  `[arrival, departure)` - and not an application convention.
- No room is let twice for one night, and the rule is a PostgreSQL exclusion
  constraint (`booking_one_room_per_night`, GiST over the room and the date
  range) rather than only an application check - so two concurrent
  confirmations for the same room cannot both stand. The loser gets a 409
  naming the room, and keeps its guest name and dates.
- Every booking carries the client's own `requestKey`, unique per property, so
  a submission retried after a lost response answers with the **original**
  booking instead of making a second one. A fresh key is a new submission and
  is treated as one.
- Every booking records **where it came from**: Direct (the default, and what
  a stay taken at the desk or over the telephone is), Airbnb, Booking.com,
  Agoda, Expedia or Other. A booking through a channel may also carry that
  channel's own confirmation number, which is optional because the number is
  often not to hand when the stay is being written down.
- These entries are **recorded by hand**. Nothing in the product contacts any
  channel: there is no credential, no import and no reconciliation, and
  `channel_reference` is a plain string referring to a record in somebody
  else's system. Live channel syncing is a later milestone.
- A direct booking has no channel confirmation number, and a reference is
  never a blank string - both are database `CHECK` constraints
  (`booking_direct_has_no_channel_reference`,
  `booking_channel_reference_not_blank`) and not only form rules, so "no
  reference" has exactly one spelling for every reader of that column.
- An unknown or differently-cased source is refused rather than quietly
  replaced by the default: a booking must not be recorded as something other
  than what it was.
- The villa's landing screen is the **front desk**: one day at a time, the
  arrivals and the departures, defaulting to today on the property's own wall
  calendar and offering tomorrow beside it. A stay starting that day is an
  arrival, a stay ending that day is a departure, and a stay can never be
  both, because a booking is at least one night.
- Below them, **In house** lists everyone else in the villa that day: guests
  who arrived on an earlier day and leave on a later one. Each has the bill,
  WhatsApp, the check-in details, and a quiet **Check out** for leaving early;
  a guest mid-stay nobody checked in can be checked in from here today.
- A room with a guest out and a guest in on the same day is a **turnover**, and
  both names are shown rather than a count, because the room has to be cleaned
  between two named people.
- Today's departures are the one thing the upcoming list cannot show: by the
  morning a guest leaves, their stay is already over. That is why the day view
  is its own query rather than a filter over the upcoming list.
- What counts as "today" and "tomorrow" is answered by the API in the
  business's zone, never by the browser, so a laptop with a wrong clock cannot
  open the desk on the wrong day — and a tab left open across midnight in
  Colombo is corrected by its next read rather than by its own guess.
- Availability is read before the write as well, because it gives a clear
  answer without relying on a database error - but it is advice, not a
  promise, and the constraint is what holds the rule.
- A villa with nothing free answers `200` with the dates and an empty list. A
  failed availability request is a different thing and is never shown as a
  villa that is full.
- A booking is **cancelled, never deleted**. It is marked `CANCELLED`, keeps
  its request key - so a retry of the submission that made it answers with
  the cancelled booking rather than booking the room again - and drops off
  the upcoming list, the front desk and availability. Owner and Reception may
  both cancel; repeating the call is safe; a stay that has already ended is
  refused.
- A cancelled stay frees its nights because `booking_one_room_per_night` is
  partial (`WHERE status = 'CONFIRMED'`). The same room can be let for the
  same dates the moment the cancellation commits.
- **iCal channel sync.** Every room has a secret calendar address
  (`/api/ical/<token>.ics`) serving its confirmed stays as "Not available"
  all-day events, with no guest details. The owner pastes it into Airbnb,
  Booking.com, Agoda or Expedia, and pastes each channel's own export
  address into the room. Those are read every 15 minutes (`ICAL_SYNC_MINUTES`)
  and on "Sync now":
  - a new event becomes a booking of the room, with that channel as source;
  - an event with new dates moves its booking;
  - an event gone from the calendar is the channel's cancellation, and its
    booking is cancelled here;
  - an event that clashes with a stay already here is not written - the same
    exclusion constraint refuses it - and is listed on the feed as a conflict.
    A clash whose every night is already a stay here is this room's own
    calendar coming back from the channel, and is not reported.
- An imported stay is cancelled on its channel, never here: the API refuses
  it, and the next sync withdraws it. Removing a calendar cancels the stays
  still to come that it brought in.
- Each channel is given its own address (`/api/ical/<token>/airbnb.ics`),
  which leaves out the stays that came from that channel.
- **Guest check-in.** From the front desk (today's arrivals) or the bookings
  list, the desk records the lead guest's full name, nationality, identity
  document (passport, national ID or driving licence) and its number, an
  optional phone and email, the party (adults, children, other guests' names)
  and notes. One `PUT` does both jobs: the first save checks the guest in,
  a later save corrects the details without moving the check-in time, so a
  double press or a retry is never a second check-in.
  - A first check-in is open from the arrival day until the departure morning,
    on the villa's calendar; a cancelled booking cannot be checked in, and a
    checked-in booking cannot be cancelled. Channel sync leaves a checked-in
    stay alone.
  - Every faulty field is reported at once: `400 { message, errors: { field:
    sentence } }`. The web form runs the same rules before sending, shows each
    fault beside its field and focuses the first one.
  - The stay takes the guest's full name, so an imported "Airbnb booking"
    becomes a person. The identity document is read one stay at a time and
    never appears in booking lists or the audit log, which records only that a
    check-in or correction happened.
  - What is typed is kept in the tab's `sessionStorage` until it is saved or
    discarded, never in `localStorage`.
- **Guest check-out.** A **Check out** button on each checked-in departure on
  the front desk, and **Check out guest** on an in-house stay in Bookings
  (for an early departure). One sheet shows the bill, takes the last payment,
  and one press finalises the bill and records the departure together, in one
  transaction.
  - Only a checked-in guest is checked out. The database holds it too: the
    check-out's key is a foreign key to the check-in.
  - A guest leaving owing money needs a note saying how it will be settled
    ("Bank transfer by Monday"); payments can still be recorded on the final
    bill afterwards. A bill that is overpaid, or still missing its room
    charge, is refused with the reason and a way to the bill.
  - The balance on screen is sent with the press. If the bill changed since
    (an extra at the bar, a payment at the other desk), it is refused with
    the new figure instead of settling an amount nobody saw.
  - Pressing twice, a retry after a lost connection, or two desks at once is
    one check-out and one invoice number.
  - An early departure is allowed and keeps the booking's dates (the nights
    stay held). A check-out pressed by mistake is undone from the same sheet;
    the bill stays final with its number.
  - Afterwards the sheet offers the thank-you message and the bill on
    WhatsApp.
- **Room calendar.** **Calendar** in the sidebar shows every room down the
  side and the days across (a week, two weeks or a month), with each stay as
  a bar from its arrival afternoon to its departure morning, so a turnover
  shares its day without overlapping.
  - Colours say where a stay stands: direct or channel, in house, not checked
    in by now, checked out. Tiles above give tonight's rooms, today's
    arrivals and departures, and how full the view is.
  - A stay opens a sheet with its check-in, check-out, bill, WhatsApp and
    cancel.
  - Free nights are chosen by pressing one, or by dragging across several
    with the mouse (a drag stops at the next stay, never jumping it). A bar
    at the bottom then offers **Book N nights**, which opens the new-booking
    form with the room and dates filled in, or **Block**. Its stepper changes
    the length from the keyboard or on a phone, where a swipe scrolls instead.
    If the room went in the meantime, the form says so and shows what is left.
- **Changing a stay.** A stay's dates, room and name are changed from its
  sheet (**Change dates or room**, on the calendar and the bookings list), or
  on the calendar by dragging its bar: the body moves it to other days or
  another room, an end changes the arrival or the departure.
  - A drop never saves on its own. The stay's dashed shadow shows where it
    would land (red over a guest or a block), and a bar at the bottom asks:
    **Move**, **Extend** or **Shorten stay**, with Enter to confirm and
    Escape to put it back. A saved change can be undone from the message
    that follows.
  - The form lists every room as free or taken on the new dates, leaving the
    stay itself out, and keeps what was typed when the API refuses.
  - The API decides: a clash with a guest or a block is refused naming it,
    and the screen reads the calendar again. A checked-in guest keeps the
    arrival date but may change room or departure; a stay from a channel,
    a checked-out guest, a stay already over or one with a final bill is
    not changed. A room charge worked out from the room prices is priced
    again for the new room and nights, and the message says from what to
    what. One typed by hand is left alone, and the message says to check it
    when the number of nights changed.
  - Dragging is for the mouse; on a phone the sheet does the same.
- **Room prices.** **Room prices** in the sidebar holds what a night costs in
  each room, in rupees or dollars for the whole villa, and seasons (high
  season, holidays) that price some nights differently. The Owner sets them;
  Reception reads them.
  - A season has a name, a first and a last night, and a price for any of
    the rooms; a room left out keeps its usual price. **Fill in** sets every
    room from its usual price plus or minus a percentage. Seasons never
    share a night: an overlap is refused naming the other season, and the
    database holds the rule too (`rate_season_one_per_night`).
  - **Price a stay** answers the guest on the phone: a room and dates, the
    total, and each run of nights at one price.
  - The new-booking form shows each free room's total for the stay. A
    direct booking's bill starts with that room charge, marked "From room
    prices", and keeps it when the prices change later. A channel's stay is
    priced by the channel and starts empty as before; a night with no price
    leaves the charge for the desk to type.
  - On the bill, a charge from the prices shows how it was worked out, and
    follows the stay when its dates or room change. Typing a charge makes it
    the desk's own; **Use room prices** puts it back.
- **Housekeeping.** **Housekeeping** in the sidebar is every room and
  whether it is ready: **To clean**, **Cleaning** or **Ready**. A check-out
  marks its room to clean in the same transaction; people move it along from
  there, and **Cleaning** may be skipped.
  - The room that matters most is at the top: one with a guest due today
    and not ready, then rooms just left, then rooms whose guest has not
    checked out yet. **To do** lists only those; **All rooms** adds the ones
    lived in, ready or off sale. A bar says how many are ready.
  - Each card has one big button for the next step, shown at once and saved
    behind it, with **Undo**. A ready room only gets small buttons, so a
    stray thumb does not mark it dirty. Who did it last, and when, is on the
    card.
  - If someone else changed the room first, the tap is refused with their
    name and the time (`from` on the request), rather than undoing their
    work. The board reads itself again every 30 seconds and whenever the
    screen comes back.
  - A note per room ("AC remote missing") stays until somebody clears it.
  - The front desk shows, beside each arrival still to check in, whether the
    room is ready.
  - **Housekeeping** is a role of its own, for a villa. The Owner picks it
    when inviting. The board names no guests, and the API refuses that role
    the bookings, bills, messages and prices; its menu holds the board alone,
    and any other address in the workspace takes it there.
- **Reports.** **Reports** in the sidebar, for the Owner of a villa, is one
  month in figures: occupancy, revenue, the average nightly rate (ADR) and
  revenue per room night (RevPAR), each beside the month before.
  - Counted the way hotels count: a night belongs to the month it is slept
    in, and a stay's room charge is split across its nights, so a stay over
    the turn of a month counts in both. A night off sale is taken out of
    what could be sold. A dollar charge counts in rupees at the rate its bill
    was finalised at, or today's rate while it is open. Room charges a
    channel collected count as revenue and are shown apart. Extras count on
    the day they were added; money received on the day it came in.
  - A stay with no room charge yet is not guessed at: the page says how
    many stays and nights the revenue leaves out, and where to fix it.
  - A chart of rooms sold each night (hover, tap or arrow keys to read a
    night, or show it as a table), where the nights came from, each room's
    occupancy and revenue, and the money received by method.
  - The month is in the address (`?month=2026-11`), so Back, reload and a
    shared link open the same month. **Download CSV** gives the whole month
    to the accountant.
- **Past stays (Owner).** A direct booking nobody entered while the guest
  was here is recorded after they left, by the Owner alone
  (`recordPastStays`). Reception keeps the ordinary rules.
  - The Owner books it with its real dates on **New booking**; a stay whose
    departure is today or earlier is refused to anyone else (403). The same
    exclusion constraint and block check apply, so a past stay cannot land on
    nights another guest held.
  - The message that confirms it offers **Check in guest**, then **Settle the
    bill and check out**: the ordinary check-in, bill and check-out sheets.
    On the calendar, an ended stay without a check-in offers the same to the
    Owner.
  - A check-out of a stay that ended before today leaves the housekeeping
    board alone - that room was cleaned long ago and may hold another guest.
    A guest leaving today still marks it to clean.
  - The Owner may cancel an ended stay nobody checked in: one entered by
    mistake, or a guest who never came.
  - The audit entries carry `pastStay: true`, and the Activity log says
    "recorded after the stay".
- **Cancelled stays.** **Cancelled stays** on the Bookings screen lists
  every cancelled booking, latest first, for the Owner and Reception: the
  room and dates, who cancelled it and when (or that the channel withdrew
  it), who booked it, and any money paid before it was cancelled, to refund
  or keep. Search by the guest's name or the channel's confirmation number;
  25 at a time. It reads; a cancellation is not undone here.
- **Activity.** **Activity** in the sidebar, for the Owner, is everything
  done in the workspace, newest first, under the day it happened: who took,
  changed and cancelled which stay, took which payment, finalised which bill,
  marked which room, changed the prices, the team or the settings - each as
  a sentence ("Nimal Desk took a payment from Asha Perera · LKR 2,500.50 ·
  Cash"). Filter by kind (bookings, money, rooms, team, settings) and by who
  did it; both live in the address. It reads the audit trail each change
  already writes in its own transaction, and shows only the fields chosen
  for each kind of change, never the raw record.
- **Room blocks.** A room is taken off sale without a guest - maintenance,
  the owner's use, or something else with a note - from the calendar's
  chosen nights or its **Block nights** button. Owner and Reception both may.
  - A block is drawn as a grey striped bar. The availability search leaves
    the room out, a booking for those nights is refused with a sentence
    naming the block, and the room's iCal export lists the nights as "Not
    available", so the channels close them too.
  - A block is refused over a guest's nights (naming the guest), over
    another block, in the past, or over 366 nights. A retried submission
    answers with the block it made.
  - The block's sheet puts the room back on sale: a block still to come is
    deleted, one under way is ended today with the past nights kept. A new
    block can be undone from the message that confirms it.
  - Blocks and stays live in two tables, so no constraint can keep them
    apart. Every writer of either - a desk booking, a channel import, a new
    block - takes the room's row lock and checks the other table in the same
    transaction; `room_block_one_per_night` keeps blocks apart from each
    other. A channel event over blocked nights is listed as a clash for the
    owner, and the channel echoing a block back is not.
  - It opens a day before today, so this morning's departures are on it.
    Previous, next, Today and a date picker move it; the length is remembered
    per browser; a phone shows a week that fits the screen.
  - A failed refresh keeps the last calendar on screen with the time it was
    read and a retry; only the newest of several quick moves is shown.
- **WhatsApp guest messages (click-to-chat).** SeranDesk sends nothing
  itself: a WhatsApp button on the front desk and on each booking opens a
  sheet with the message written out, and "Open WhatsApp" opens the villa's
  own WhatsApp (app, Desktop or Web) through a `wa.me` link with the guest
  and the words in place. Staff press Send there; replies come to the
  villa's WhatsApp. No Meta account, approval or cost.
  - Five messages: booking confirmation, before arrival, welcome, thank
    you and the bill. The sheet suggests the one that fits the stay. Each has standard
    wording; the Owner can reword them on the **Messages** page with
    `{firstName}`, `{guest}`, `{villa}`, `{room}`, `{arrival}`, `{departure}`
    and `{nights}`. A blank SeranDesk cannot fill (a typo such as
    `{chekin}`) is refused, so it never reaches a guest.
  - The guest's number is optional on a booking, taken from the check-in
    form, or added in the sheet. It is stored in international form
    (`booking_guest_phone_e164`); a number starting with 0 is read as Sri
    Lankan (+94), and the international form is shown before saving.
  - Each message opened is noted against the stay (`guest_message`), so the
    desk sees a guest has been messaged. It is a note that the button was
    pressed, not proof of delivery. If the note fails, WhatsApp has still
    opened, and the sheet offers to note it again.
  - If the villa's wording cannot be loaded, the sheet falls back to the
    standard wording, so a guest can always be messaged. "Copy message" covers
    a computer with no WhatsApp.
- **Guest bills.** A **Bill** button on the front desk (departures, and
  arrivals once checked in) and "Bill" in each booking's menu open one bill per
  stay: the room charge, extras, payments and the balance.
  - Money is whole cents end to end; a rate is ten-thousandths of a rupee per
    dollar. Nothing is ever a floating-point number in the database.
  - **Dollars to rupees.** A room charge may be in LKR or USD. Booking.com,
    Airbnb, Agoda and Expedia stays start in USD. The USD rate is fetched
    from `open.er-api.com` (at most every 6 hours, 5-second timeout, retried no
    sooner than 10 minutes after a failure) and the Owner may set a **house
    rate** on **Menu & rates**, which wins while it is set. A bill keeps the
    rate it was finalised at, so a rate change never alters a bill already
    given to a guest. With no rate at all, a dollar bill cannot be totalled or
    finalised, and says so.
  - **Who took the room money.** Airbnb, Agoda and Expedia collect the room
    charge themselves and pay the villa out, so on those the room is shown
    "paid to Airbnb" and is not owed by the guest; the guest pays only the
    extras. Booking.com and direct stays default to the guest paying the
    villa. The desk can switch either way per bill.
  - **Menus.** The free breakfast menu is shown and never charged. Paid
    dishes are added to a bill with one press; anything else is typed with a
    price. A dish is retired rather than deleted, so old bills still read.
  - **Payments** are recorded in rupees by method (cash, card, bank transfer,
    other). A payment larger than the balance is refused.
  - **Finalise** gives the bill its number (`INV-2026-0001`, counted per
    villa per year) and fixes its charges; payments can still be recorded.
    Only the Owner can reopen it, and it keeps its number.
  - Every add carries a request key, so a double press or a retry after a
    dropped connection records once. The bill row is locked while it changes.
  - **The guest's copy.** Each bill has a long random link,
    `/b/<64 hex>`, that opens a print-ready invoice with no sign-in: no phone
    number, notes or staff names on it. "Print or save as PDF" uses the
    browser's own dialog. A bill not yet final is marked as a draft.
    "Send on WhatsApp" on the bill opens the bill message, which fills in
    `{invoice}`, `{billTotal}`, `{billDue}` and `{billLink}`.
  - No service charge or taxes are added.
- **Settings (Owner).** The villa's name, address, phone and email, and its
  logo. The logo shows in the top bar and at the head of every guest's bill;
  the contact details are printed on the bill.
  - The browser prepares a chosen logo before sending it: scaled to fit 512
    pixels and saved as WebP (PNG where WebP cannot be written), so a large
    photo or an SVG arrives small and plain. Nothing is saved until the
    preview is confirmed.
  - The API reads the image's real type and size from its own bytes: only
    PNG, JPEG and WebP, 64 to 4096 pixels, at most 512 KB. An SVG or a file
    that only claims to be an image is refused. The bytes are stored in
    `business_logo` and served at `/api/public/logos/<key>` with a key that
    changes on every upload, so it is cached for good.
- **Installable app (PWA).** On a phone, "Add to Home Screen" (or "Install
  app" in the sidebar on Android and desktop Chrome or Edge; the Share-menu
  steps on an iPhone) gives SeranDesk its own icon and opens it full screen.
  - `app/manifest.ts`, the icons drawn from the SeranDesk mark
    (`/pwa-icon/192`, `/pwa-icon/512`, `/pwa-icon/maskable-512`,
    `app/apple-icon.tsx`), and `public/sw.js`.
  - The service worker only shows `public/offline.html` when a page cannot
    load. It caches nothing else on purpose: bookings and bills are always
    read live, so a phone never shows an out-of-date room list. A bar across
    the workspace says when the phone is offline.
  - Installing needs HTTPS (localhost is allowed for testing). Serve the web
    app and the API under one site, such as `app.example.com` and
    `api.example.com`, so iPhones keep the sign-in cookie.
- Calendar addresses an owner adds must be public HTTPS in production; plain
  HTTP and local addresses are accepted only in development and tests.
- Invitations are bound to one business, one address and one role, carry a
  seven-day expiry, and can be accepted once. Only the SHA-256 of the token is
  stored. Resending supersedes the older link.
- An invitation can only be accepted by an account holding that **verified**
  address.

## API endpoints

| Endpoint | Access |
| --- | --- |
| `GET /api/health` | Public. Status only. |
| `POST /api/auth/register` · `sign-in` · `verify-email` · `forgot-password` · `reset-password` | Public |
| `POST /api/auth/sign-out` · `resend-verification` · `GET /api/auth/me` | Signed in |
| `POST /api/businesses` | Signed in, confirmed address |
| `GET /api/businesses/:businessId` | Member of that business |
| `GET /api/businesses/:businessId/properties` | Member of that business |
| `GET /api/businesses/:businessId/rooms` | Member of that business. Read-only. |
| `POST /api/businesses/:businessId/rooms` | Owner of that business |
| `GET /api/businesses/:businessId/bookings` | Owner or Reception. Upcoming stays, soonest arrival first. |
| `GET /api/businesses/:businessId/bookings/day?date=` | Owner or Reception. One day's `arrivals`, `departures`, and the guests `staying` (arrived before it, leaving after it); `date` defaults to today in the property's zone. |
| `GET /api/businesses/:businessId/bookings/availability?arrival=&departure=` | Owner or Reception |
| `GET /api/businesses/:businessId/bookings/calendar?from=&days=` | Owner or Reception. Every room, and the confirmed stays and room blocks holding a night in `[from, from + days)`; `from` defaults to today in the property's zone, `days` to 14 (1 to 62). |
| `POST /api/businesses/:businessId/room-blocks` | Owner or Reception. `{ roomId, start, end, reason, note?, requestKey }` takes `[start, end)` off sale; `reason` is `MAINTENANCE`, `OWNER_USE` or `OTHER` (which needs a note). 409 over a guest or another block. |
| `DELETE /api/businesses/:businessId/room-blocks/:blockId` | Owner or Reception. Puts the room back on sale: `deleted` for a block still to come, `ended` (today) for one under way; 409 when already over. |
| `POST /api/businesses/:businessId/bookings` | Member of that business: Owner or Reception |
| `PATCH /api/businesses/:businessId/bookings/:bookingId` | Owner or Reception. `{ roomId?, arrival?, departure?, guestName? }` changes a stay; returns `{ booking, changed, billNeedsReview, billRepriced }`. 409 over a guest or a block, for a channel's stay, a checked-out guest, a final bill, or a checked-in guest's arrival. |
| `POST /api/businesses/:businessId/bookings/:bookingId/cancel` | Member of that business: Owner or Reception |
| `GET /api/businesses/:businessId/bookings/:bookingId/check-in` | Owner or Reception. The stay and its check-in record (`null` until then). |
| `PUT /api/businesses/:businessId/bookings/:bookingId/check-in` | Owner or Reception. Checks in, or corrects the record. |
| `GET /api/businesses/:businessId/bookings/:bookingId/check-out` | Owner or Reception. The stay, its bill, and its check-out (`null` until then). |
| `POST /api/businesses/:businessId/bookings/:bookingId/check-out` | Owner or Reception. `{ balanceNote?, expectedDue? }`. Finalises the bill and checks out. Safe to repeat. |
| `DELETE /api/businesses/:businessId/bookings/:bookingId/check-out` | Owner or Reception. Undoes a check-out; the bill stays final. Safe to repeat. |
| `GET /api/businesses/:businessId/message-templates` | Member. The four messages, with the villa's wording or the standard one. |
| `PUT` · `DELETE /api/businesses/:businessId/message-templates/:kind` | Owner. Rewords a message, or resets it to the standard wording. |
| `GET` · `POST /api/businesses/:businessId/bookings/:bookingId/messages` | Owner or Reception. Messages opened for a stay; note one. |
| `PUT /api/businesses/:businessId/bookings/:bookingId/guest-phone` | Owner or Reception. Sets or clears the guest's WhatsApp number. |
| `PATCH /api/businesses/:businessId` | Owner. Name, address, phone, email; a field left out is kept. |
| `PUT` · `DELETE /api/businesses/:businessId/logo` | Owner. The image itself as the body (`image/png`, `image/jpeg` or `image/webp`). |
| `GET /api/public/logos/:key` | Public. A villa's logo; nothing for a suspended business. |
| `GET /api/businesses/:businessId/menu` | Member. Both menus, retired dishes included. |
| `POST /api/businesses/:businessId/menu` · `PATCH .../menu/:itemId` | Owner. Adds, edits, retires or restores a dish. |
| `GET /api/businesses/:businessId/exchange-rate` | Member. The USD rate bills use, fetched again when over 6 hours old. |
| `POST .../exchange-rate/refresh` · `PUT` · `DELETE .../exchange-rate/house` | Owner. Fetches the market rate now; sets or clears the house rate. |
| `GET /api/businesses/:businessId/bookings/:bookingId/bill` | Owner or Reception. The stay's bill, made on first read. |
| `PUT .../bill/room` · `POST .../bill/lines` · `DELETE .../bill/lines/:lineId` | Owner or Reception, while the bill is open. `PUT .../bill/room` takes `{ amount?, currency?, collectedBy? }`, or `{ usePrices: true }` to price the room charge from the room prices (409 when a night has no price). |
| `GET /api/businesses/:businessId/bookings/cancelled?q=&cursor=&limit=` | Owner or Reception, of a villa. Cancelled stays, latest cancellation first: `{ timezone, total, bookings, nextCursor }`. `q` searches the guest's name and the confirmation number; `limit` 1-100, 25 unless asked. |
| `GET /api/businesses/:businessId/activity?kind=&person=&cursor=&limit=` | Owner. The activity log, newest first: `{ timezone, entries, nextCursor, people }`. Each entry names its `actor`, the `booking` and `room` it was about, a `target` person, and `details` chosen for its `action`. `kind` is bookings, money, rooms, team or settings; `person` a user id; `limit` 1-100, 50 unless asked. |
| `GET /api/businesses/:businessId/reports?month=YYYY-MM` | Owner, of a villa. One month (this one on the villa's calendar when `month` is absent): `occupancy`, `revenue` (room, extras, ADR, RevPAR, villa- and channel-collected, and the stays it leaves out), `payments` by method, `stays`, `sources`, `byRoom`, `daily`, and the month before's headline figures as `previous`. Money in rupee cents. A bad month is a 400. |
| `GET /api/businesses/:businessId/housekeeping` | Owner, Reception or Housekeeping, of a villa. `{ board: { today, timezone, rooms } }`: each room's `status` (`DIRTY`, `CLEANING`, `CLEAN`), who changed it and when, its `note`, and today's `leaving`, `arriving`, `occupied`, `staying`, `blocked` and `nextArrival`. No guest names. |
| `PATCH /api/businesses/:businessId/housekeeping/rooms/:roomId` | Owner, Reception or Housekeeping. `{ status?, from?, note? }`; a different status than `from` now is a 409 naming who changed it. A note is at most 200 characters; `""` or `null` clears it. Answers `{ board, changed }`. |
| `GET /api/businesses/:businessId/room-prices` | Owner or Reception. The currency, each room's `nightlyRate`, and the seasons with their prices. |
| `PUT /api/businesses/:businessId/room-prices` | Owner. `{ currency?, rooms: [{ roomId, nightlyRate }] }`; null clears a price. Every price is checked before any is saved; a 400 names each room (`room:<id>`). |
| `POST` · `PUT /api/businesses/:businessId/room-prices/seasons[/:seasonId]` · `DELETE …/seasons/:seasonId` | Owner. `{ name, start, end, rates: [{ roomId, amount }] }`, `end` the first night after; at most 366 nights; 409 over another season. |
| `GET /api/businesses/:businessId/room-prices/quote?roomId=&arrival=&departure=` | Owner or Reception. One room and stay, priced night by night: `{ currency, nights, total, missingNights, runs }`. The availability search carries the same `price` for each free room. |
| `POST .../bill/payments` · `DELETE .../bill/payments/:paymentId` | Owner or Reception. Removing a payment only while open. |
| `POST .../bill/finalize` | Owner or Reception. Numbers and fixes the bill. |
| `POST .../bill/reopen` | Owner |
| `GET /api/public/bills/:token` | Public. The 64-hex token is the access control. |
| `GET /api/businesses/:businessId/rooms/:roomId/channels` | Owner of that business. Export address and imported calendars. |
| `POST /api/businesses/:businessId/rooms/:roomId/channels` | Owner. Adds a channel calendar and reads it. |
| `POST /api/businesses/:businessId/rooms/:roomId/channels/:feedId/sync` | Owner. Reads it now. |
| `DELETE /api/businesses/:businessId/rooms/:roomId/channels/:feedId` | Owner |
| `GET /api/ical/:token.ics` · `GET /api/ical/:token/:channel.ics` | Public. The token is the access control. |
| `GET /api/businesses/:businessId/properties/:propertyId/rooms` | Member of that business |
| `POST /api/businesses/:businessId/properties/:propertyId/rooms` | Owner of that business |
| `GET /api/businesses/:businessId/team` and its invite routes | Owner of that business |
| `GET /api/invitations/preview` | Public, read-only, does not consume the token |
| `POST /api/invitations/accept` | Signed in, verified, invited address |
| `GET /api/platform/businesses` · `POST .../status` | Super Admin |
| `GET /api/dev/mail` | Development only |

## Tests

```powershell
npm run test:integration
```

Runs against the isolated Neon `test` branch and refuses to run anywhere else:
the harness checks `NEON_BRANCH` before it truncates anything. Suites cover
accounts and onboarding, invitations, cross-business isolation with Reception
permissions, access revocation, and rooms - including duplicate names,
concurrent submissions of the same name, a property reached from the wrong
business, and both workspace shapes: one that already has a property and an
older one that has none.

Bookings add a suite of their own: an ordinary booking that survives a
refresh, overlapping dates, a stay that swallows another whole, same-day
turnover in both directions, two and three concurrent confirmations of the
same room, a retry after a lost response (and the same submission arriving
twice at once), isolation between two businesses in both directions, dates
that are not a stay, and a restaurant workspace that has no bookings at all.

The front desk day has a suite of its own: a stay starting that day and one
ending it, a guest mid-stay who is in neither list, a same-day turnover of one
room with both guests named, today by default in `Asia/Colombo`, tomorrow's
arrivals kept off today and today's departures kept off tomorrow, the same
stay read as tomorrow's arrival and then as today's, two villas booked on the
same day in the same room name, Reception's own access, a restaurant answering
404, and a `date` that is not a date refused rather than quietly shown as
today. The midnight rollover itself is asserted against a frozen clock in
`src/common/dates.spec.ts`, which `npm test` runs.

Cancellation has a suite of its own (`cancellation.e2e-spec.ts`): the
nights freed and let again, a repeat and three concurrent cancellations
writing one audit entry, a retry of the original submission, Reception's
access, another business's booking, an ended stay, and the constraint itself
refusing two confirmed stays on one night. Channel sync
(`channels.e2e-spec.ts`) runs against a local fake channel: import, a second
read and two at once, a moved and a withdrawn stay, a clash and an echo, a
failing address, removal, the timer's claim, the export and its per-channel
form, and access. The iCal parser and writer are unit tested in
`src/channels/ical.spec.ts`. Check-in (`check-in.e2e-spec.ts`) covers the
first check-in and its tidying, a correction keeping the time, three saves
at once making one check-in, every fault reported together, the arrival-day
window, a cancelled booking, cancellation refused after check-in, Reception's
access and another business's guest. Check-out (`check-out.e2e-spec.ts`)
covers settling in full, Reception, a channel-collected room, an early
departure, a balance refused without a note and kept with one, payments
after check-out, an overpaid bill, a bill with no room charge, a balance that
changed while the sheet was open, a never checked-in and a cancelled stay, a
repeat and two desks at once making one check-out and one invoice, undo and
check-out again, and another business's guest. The calendar (`calendar.e2e-spec.ts`)
covers every room in order, the default day, the half-open edges of the
range, cancelled stays, another villa, the 62-day limit and bad input, a
year end, Reception and a restaurant. Room blocks (`room-blocks.e2e-spec.ts`)
cover the calendar, the search and the booking refusal with half-open edges,
a block over a guest or another block, a repeated submission, a block and a
booking racing for the same nights, field-by-field validation, deleting and
ending a block, roles and other villas, and the iCal export and import.
Changing a stay (`booking-changes.e2e-spec.ts`) covers moving room, dates and
name, an unchanged request, a clash with a guest or a block and a turnover,
two desks racing for one room, a checked-in guest, past and ended stays,
cancelled, channel, checked-out and final-bill stays, the bill review flag,
validation, roles, and availability leaving the stay itself out. Room
prices (`room-prices.e2e-spec.ts`) cover setting and clearing prices with
every one checked first, seasons that may touch but not overlap, their
shape, editing and removing, quotes across a season's edges and with
unpriced nights, the availability search's prices, a direct stay's bill
priced at booking and kept when prices change, a channel's stay left alone,
the guest's bill showing the charge but not the arithmetic, repricing a
moved stay until a charge is typed, **Use room prices**, and roles. The
pricing arithmetic has unit tests in `apps/api/src/billing/pricing.spec.ts`
and `apps/web/lib/prices.test.ts`. Housekeeping
(`housekeeping.e2e-spec.ts`) covers rooms starting ready, what today means
for each room without a guest's name in the answer, a check-out marking its
room to clean, moving a room along, a change somebody else made first
refused with their name, notes trimmed, kept and cleared, field checks,
another villa's rooms and a restaurant, and the Housekeeping role reaching
the board and refused every route that names a guest. The board's order and
wording are unit tested in `apps/web/lib/housekeeping.test.ts`. Reports
(`reports.e2e-spec.ts`) cover a month added up by hand - a stay split
across two months, a block, a dollar charge at the villa's rate, a channel's
share, a stay with no charge and a cancelled one - this month's extras,
payments and cancellations, and the Owner-only, villa-only and bad-month
refusals. The counting rules are unit tested in
`apps/api/src/reports/report.spec.ts`, and the page's wording, deltas and
CSV in `apps/web/lib/reports.test.ts`. Cancelled stays and activity
(`activity.e2e-spec.ts`) cover the order, who cancelled and what was paid,
a channel's withdrawal, search, paging with nothing repeated or skipped,
every line of a booking's life in the log, the kind and person filters,
the raw metadata kept off the screen, and the Owner-only, desk-only and
other-business refusals; which fields each action shows, and the cursor, in
`apps/api/src/activity/activity.spec.ts`, and the sentences in
`apps/web/lib/activity.test.ts`. The web app's calendar arithmetic has
unit tests in `apps/web/lib/calendar.test.ts` (`npm test --workspace @serandesk/web`). Guest messages (`messages.e2e-spec.ts`)
cover the standard and reworded wording, a reset, refused blanks, the
number at booking, on the stay and from check-in, the database's own check
on its form, the message notes, a cancelled stay, Reception and another
business. Phone numbers are unit tested in `src/common/phone.spec.ts`.
Billing (`billing.e2e-spec.ts`) runs against a local fake rates server: the
source defaults, a dollar room at the market and the house rate, menus and
retired dishes, retried adds and payments recorded once, overpayment,
finalising and its number, the locked rate, reopening, the public link and
Reception's and another business's access. Money is unit tested in
`src/common/money.spec.ts`. Settings (`settings.e2e-spec.ts`) cover saving and
clearing the details with every fault named at once, the logo uploaded,
served, replaced under a new key and removed, a fake image, an SVG, an image
too small or too heavy, a suspended business, Reception and another business,
and the logo and details on the guest's bill. Image reading is unit tested in
`src/common/image.spec.ts`.

The booking source has its own cases: the default when nothing is sent, each
channel with its confirmation number, a channel booking with no number yet, a
blank number stored as nothing, a direct booking refused a number by both the
API and the database, an unknown and a wrongly-cased channel, and a retry that
answers with the source originally recorded rather than the one re-sent.

## Theme

From the product design plan (v0.2). Defined once in `apps/web/app/globals.css`.

| Token | Hex | Used for |
| --- | --- | --- |
| Lagoon | `#145E58` | Primary actions and navigation, with white text |
| Warm sand | `#F6F3EB` | Page background |
| Porcelain | `#FFFFFF` | Cards |
| Ink | `#182D31` | Body text and money amounts |
| Apricot | `#F2B389` | Attention panels, with Ink text |

## Notes

- Money will be stored in integer minor units (cents), never as decimals.
- Business dates use `Asia/Colombo`; the pilot currency is `LKR`.
- The database URL, the session secret and every other secret live only in the
  API process. The browser is given one value, `NEXT_PUBLIC_API_URL`, which is
  an address and not a secret.
- Two connection strings come from Neon. The API uses the **pooled** one
  (`DATABASE_URL`); migrations use the **direct** one
  (`DATABASE_URL_UNPOOLED`), because migrations cannot run through a pooler.
- Local-only files, all gitignored: `.env.local` (development credentials),
  `.env.test` (test branch), `.neon`, `apps/api/.env` and
  `apps/web/.env.local`. Recreate `.env.local` with `neon env pull`; copy the
  others from the matching `.env.example`.
- The audit trail records who invited or removed a member and who changed a
  business status. It deliberately holds no passwords, session ids or invite
  tokens.

## Not built yet

Kitchen tickets for breakfast orders, split bills, refunds, discounts,
deposits taken in dollars, and taxes or a service charge. Payments are
recorded in rupees only.

Rooms themselves stop at creation and listing in this milestone: there is no
rename, no removal and no per-room detail screen yet.

Bookings stop at manual creation, changing dates, room and name,
cancellation, availability, the upcoming list, the front desk day, check-in
and check-out. An early check-out keeps the booked nights held unless the
departure is changed first. Room prices are one price per room per night:
there are no rate plans (non-refundable, breakfast or not), no minimum
stays, no per-guest pricing, no discounts, and nothing is pushed to the
channels. There is no guest profile carried between stays, no document scan
or photo, and no
drag-to-move on a touch screen (the stay's sheet changes it there), and a block's dates are not edited in place (end it and block again). Cancelled stays are kept but not listed anywhere yet. The front desk offers today and tomorrow and no other day:
it is the shift, not a diary. Housekeeping has three states and a note: no
inspections, no linen or minibar counts, no daily service for a room that is
lived in (it can be moved along by hand), and nothing is sent to anyone's
phone; the board is read, not pushed. Reports are one month at a time, in
rupees: no custom date ranges, no year view, no forecast, no commission or
tax figures, and every room counts for the whole month whenever it was added.
The activity log starts with what was recorded: a stay's guest is named as
it is now, a channel's imported stay is named by its room, and there is no
export or search in it yet.

**Channel sync is iCal only.** iCal carries dates and nothing else: an
imported stay is named "Airbnb booking" and so on, with no guest name, price
or confirmation number. The channels read this room's calendar on their own
schedule, often hourly, so a stay taken on two channels inside that gap can
still clash - only the stays in here are protected by the database. There is
no API connection to any channel, no rates or availability push, and the
export address is not yet rotatable. A real-time connection goes through a
channel manager API, a later milestone. The calendar addresses only work for
the channels once the API runs at a public HTTPS address set in
`API_PUBLIC_URL`.
# Serandesk
