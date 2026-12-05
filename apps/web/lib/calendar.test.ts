import { describe, expect, it } from "vitest";
import {
  addDays,
  blockAsStay,
  blockedFigures,
  blockFormProblems,
  blockTitle,
  daysOf,
  freeNights,
  headingFor,
  isIsoDate,
  longestFrom,
  newBookingHref,
  planClash,
  planDrag,
  samePlan,
  stayChanges,
  nightsInView,
  occupancy,
  percent,
  placeBar,
  rangeLabel,
  startFor,
  stayState,
  stretchSelection,
  todayInZone,
} from "./calendar";

const stay = (roomId: string, arrival: string, departure: string) => ({
  roomId,
  arrival,
  departure,
});

describe("calendar dates", () => {
  it("adds days across a month and a year end", () => {
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
    expect(addDays("2027-03-01", -1)).toBe("2027-02-28");
    expect(addDays("2028-03-01", -1)).toBe("2028-02-29");
  });

  it("knows a real date from a shaped string", () => {
    expect(isIsoDate("2027-02-28")).toBe(true);
    expect(isIsoDate("2027-02-30")).toBe(false);
    expect(isIsoDate("27-02-2027")).toBe(false);
    expect(isIsoDate(null)).toBe(false);
  });

  it("reads today on the villa’s calendar, not the browser’s", () => {
    // 20:00 UTC on 4 Dec is already 01:30 on 5 Dec in Colombo.
    const instant = new Date("2026-12-04T20:00:00Z");
    expect(todayInZone("Asia/Colombo", instant)).toBe("2026-12-05");
    expect(todayInZone("America/New_York", instant)).toBe("2026-12-04");
    expect(todayInZone("Not/AZone", instant)).toBe("2026-12-04");
  });

  it("opens a day before today, for this morning’s departures", () => {
    expect(startFor("2026-12-05")).toBe("2026-12-04");
  });

  it("labels the columns and the range", () => {
    expect(daysOf("2026-12-30", 4)).toEqual([
      "2026-12-30",
      "2026-12-31",
      "2027-01-01",
      "2027-01-02",
    ]);
    expect(headingFor("2027-01-01", false)).toMatchObject({
      day: 1,
      month: "Jan",
    });
    expect(headingFor("2027-01-02", false).month).toBeNull();
    expect(headingFor("2027-01-02", false).weekend).toBe(true); // a Saturday
    expect(rangeLabel("2026-12-05", 14)).toBe("5 – 18 Dec 2026");
    expect(rangeLabel("2026-12-28", 14)).toBe("28 Dec 2026 – 10 Jan 2027");
    expect(rangeLabel("2027-01-28", 7)).toBe("28 Jan – 3 Feb 2027");
  });
});

describe("placing a stay", () => {
  const from = "2027-03-10";

  it("runs from the middle of the arrival day to the middle of the departure day", () => {
    expect(placeBar(stay("r", "2027-03-11", "2027-03-13"), from, 10)).toEqual({
      left: 0.15,
      width: 0.2,
      clippedStart: false,
      clippedEnd: false,
    });
  });

  it("runs to the edge, and says so, when it began before or ends after the view", () => {
    const placed = placeBar(stay("r", "2027-03-01", "2027-03-30"), from, 10);
    expect(placed).toEqual({
      left: 0,
      width: 1,
      clippedStart: true,
      clippedEnd: true,
    });
  });

  it("still shows a stay leaving on the first morning, as half a day", () => {
    const placed = placeBar(stay("r", "2027-03-07", "2027-03-10"), from, 10);
    expect(placed?.left).toBe(0);
    expect(placed?.width).toBeCloseTo(0.05);
  });

  it("draws nothing for a stay wholly outside the view", () => {
    expect(
      placeBar(stay("r", "2027-03-01", "2027-03-09"), from, 10),
    ).toBeNull();
    expect(
      placeBar(stay("r", "2027-03-20", "2027-03-22"), from, 10),
    ).toBeNull();
  });

  it("counts only the nights inside the view", () => {
    expect(
      nightsInView(stay("r", "2027-03-08", "2027-03-12"), from, 10),
    ).toEqual([0, 1]);
    expect(
      nightsInView(stay("r", "2027-03-18", "2027-03-25"), from, 10),
    ).toEqual([8, 9]);
    expect(
      nightsInView(stay("r", "2027-03-01", "2027-03-10"), from, 10),
    ).toEqual([]);
  });
});

describe("a stay’s state", () => {
  const base = {
    arrival: "2027-03-10",
    departure: "2027-03-12",
    checkedInAt: null,
    checkedOutAt: null,
  };

  it("follows check-in and check-out", () => {
    expect(stayState(base, "2027-03-09")).toBe("upcoming");
    expect(stayState(base, "2027-03-10")).toBe("upcoming");
    expect(stayState(base, "2027-03-11")).toBe("no-show");
    expect(stayState({ ...base, checkedInAt: "x" }, "2027-03-11")).toBe(
      "in-house",
    );
    expect(
      stayState({ ...base, checkedInAt: "x", checkedOutAt: "y" }, "2027-03-12"),
    ).toBe("departed");
  });
});

describe("occupancy", () => {
  const bookings = [
    stay("a", "2027-03-09", "2027-03-11"), // nights 9, 10
    stay("b", "2027-03-10", "2027-03-13"), // nights 10, 11, 12
    stay("a", "2027-03-11", "2027-03-12"), // night 11: a turnover in room a
  ];

  it("counts room-nights in view, tonight, and today’s comings and goings", () => {
    expect(occupancy(bookings, 3, "2027-03-10", 4, "2027-03-11")).toEqual({
      bookedNights: 5, // a: 10, 11 · b: 10, 11, 12
      totalNights: 12,
      tonight: 2,
      arrivalsToday: 1,
      departuresToday: 1,
    });
  });

  it("has no tonight when today is not in view", () => {
    expect(
      occupancy(bookings, 3, "2027-04-01", 7, "2027-03-11").tonight,
    ).toBeNull();
  });

  it("never divides by nothing", () => {
    expect(percent(0, 0)).toBe(0);
    expect(percent(5, 12)).toBe(42);
  });
});

describe("free nights", () => {
  it("offers only nights from today on that no stay holds", () => {
    const free = freeNights(
      ["a", "b"],
      [stay("a", "2027-03-11", "2027-03-13")],
      "2027-03-10",
      5,
      "2027-03-11",
    );
    // Column 0 is yesterday; room a is held on columns 1 and 2.
    expect([...free.get("a")!]).toEqual([3, 4]);
    expect([...free.get("b")!]).toEqual([1, 2, 3, 4]);
  });

  it("links a free night to the new-booking form with the stay filled in", () => {
    expect(newBookingHref("biz", "room-1", "2027-03-31")).toBe(
      "/app/biz/bookings?new=1&arrival=2027-03-31&departure=2027-04-01&room=room-1",
    );
  });
});

describe("choosing nights", () => {
  // Columns 2, 3 and 6 are taken; 0 and 1 are past.
  const free = new Set([2, 4, 5, 7, 8, 9]);

  it("grows a drag from where it began, and stops at the first taken night", () => {
    expect(stretchSelection(free, 4, 4)).toEqual({ first: 4, last: 4 });
    expect(stretchSelection(free, 4, 5)).toEqual({ first: 4, last: 5 });
    // Dragging across a stay never reaches the free nights beyond it.
    expect(stretchSelection(free, 4, 9)).toEqual({ first: 4, last: 5 });
    expect(stretchSelection(free, 5, 0)).toEqual({ first: 4, last: 5 });
    expect(stretchSelection(free, 9, 7)).toEqual({ first: 7, last: 9 });
  });

  it("offers as many nights as are free, and more past the edge of the view", () => {
    expect(longestFrom(free, 4, 10)).toBe(2);
    expect(longestFrom(free, 3, 10)).toBe(0);
    // 7, 8, 9 reach the last column: what lies beyond is checked on booking.
    expect(longestFrom(free, 7, 10)).toBe(60);
    expect(longestFrom(free, 7, 10, 5)).toBe(5);
  });

  it("books several nights at once", () => {
    expect(newBookingHref("biz", "r", "2027-03-10", "2027-03-13")).toBe(
      "/app/biz/bookings?new=1&arrival=2027-03-10&departure=2027-03-13&room=r",
    );
  });
});

describe("room blocks", () => {
  const block = {
    roomId: "a",
    start: "2027-03-11",
    end: "2027-03-14",
    reason: "MAINTENANCE" as const,
    note: null,
  };

  it("takes blocked nights off what is free", () => {
    const free = freeNights(
      ["a"],
      [blockAsStay(block)],
      "2027-03-10",
      6,
      "2027-03-10",
    );
    expect([...free.get("a")!]).toEqual([0, 4, 5]);
  });

  it("counts blocked room-nights and rooms off sale tonight", () => {
    expect(blockedFigures([block], "2027-03-10", 7, "2027-03-12")).toEqual({
      blockedNights: 3,
      blockedTonight: 1,
    });
    expect(blockedFigures([block], "2027-03-10", 7, "2027-03-14")).toEqual({
      blockedNights: 3,
      blockedTonight: 0,
    });
    expect(
      blockedFigures([block], "2027-04-01", 7, "2027-03-12").blockedTonight,
    ).toBeNull();
  });

  it("names a block by its note, or else its reason", () => {
    expect(blockTitle(block)).toBe("Maintenance");
    expect(blockTitle({ ...block, note: "New roof" })).toBe("New roof");
    expect(blockTitle({ reason: "OWNER_USE", note: null })).toBe("Owner’s use");
  });

  it("says what is wrong with the form, field by field", () => {
    const good = {
      roomId: "a",
      start: "2027-03-11",
      end: "2027-03-14",
      reason: "MAINTENANCE" as const,
      note: "",
    };
    const today = "2027-03-10";
    expect(blockFormProblems(good, today)).toEqual({});
    expect(
      blockFormProblems({ ...good, start: today, end: "2027-03-11" }, today),
    ).toEqual({});
    expect(
      blockFormProblems({ ...good, roomId: "" }, today).room,
    ).toBeDefined();
    expect(
      blockFormProblems({ ...good, start: "2027-03-09" }, today).start,
    ).toMatch(/passed/);
    expect(
      blockFormProblems({ ...good, end: "2027-03-11" }, today).end,
    ).toMatch(/at least one day/);
    expect(
      blockFormProblems({ ...good, end: "2028-03-12" }, today).end,
    ).toMatch(/366/);
    expect(blockFormProblems({ ...good, end: "" }, today).end).toBeDefined();
    expect(
      blockFormProblems({ ...good, reason: "OTHER", note: "  " }, today).note,
    ).toMatch(/Say what/);
    expect(
      blockFormProblems({ ...good, note: "x".repeat(121) }, today).note,
    ).toMatch(/120/);
  });
});

describe("changing a stay on the calendar", () => {
  const today = "2027-03-10";
  const stay = {
    id: "s",
    roomId: "a",
    arrival: "2027-03-12",
    departure: "2027-03-15",
    checkedInAt: null,
    checkedOutAt: null,
    imported: false,
  };
  const inHouse = {
    ...stay,
    arrival: "2027-03-09",
    departure: "2027-03-12",
    checkedInAt: "x",
  };

  it("says what may change, as the API does", () => {
    expect(stayChanges(stay, today)).toEqual({
      dates: true,
      start: true,
      end: true,
      room: true,
    });
    expect(stayChanges(inHouse, today)).toEqual({
      dates: false,
      start: false,
      end: true,
      room: true,
    });
    expect(stayChanges({ ...stay, imported: true }, today)).toBeNull();
    expect(stayChanges({ ...inHouse, checkedOutAt: "y" }, today)).toBeNull();
    expect(
      stayChanges(
        { ...stay, arrival: "2027-03-05", departure: "2027-03-10" },
        today,
      ),
    ).toBeNull();
  });

  it("moves a whole stay, keeping its nights and never into the past", () => {
    expect(planDrag(stay, "move", 2, "b", today)).toEqual({
      roomId: "b",
      arrival: "2027-03-14",
      departure: "2027-03-17",
    });
    expect(planDrag(stay, "move", -5, "a", today)).toEqual({
      roomId: "a",
      arrival: "2027-03-10",
      departure: "2027-03-13",
    });
    // A checked-in guest changes room only.
    expect(planDrag(inHouse, "move", 3, "b", today)).toEqual({
      roomId: "b",
      arrival: "2027-03-09",
      departure: "2027-03-12",
    });
  });

  it("stretches either end, keeping at least one night", () => {
    expect(planDrag(stay, "end", 2, "b", today)).toEqual({
      roomId: "a",
      arrival: "2027-03-12",
      departure: "2027-03-17",
    });
    expect(planDrag(stay, "end", -9, "a", today).departure).toBe("2027-03-13");
    expect(planDrag(stay, "start", -1, "a", today).arrival).toBe("2027-03-11");
    expect(planDrag(stay, "start", -9, "a", today).arrival).toBe(today);
    expect(planDrag(stay, "start", 9, "a", today).arrival).toBe("2027-03-14");
    // In house: may leave this morning, not before; the start stays.
    expect(planDrag(inHouse, "end", -5, "a", today).departure).toBe(today);
    expect(planDrag(inHouse, "start", -1, "a", today).arrival).toBe(
      "2027-03-09",
    );
  });

  it("names what is in the way of a plan", () => {
    const bookings = [
      { ...stay, guestName: "Self" },
      {
        id: "o",
        roomId: "b",
        arrival: "2027-03-15",
        departure: "2027-03-18",
        guestName: "Emma",
      },
    ];
    const blocks = [
      {
        roomId: "c",
        start: "2027-03-12",
        end: "2027-03-13",
        reason: "MAINTENANCE" as const,
        note: null,
      },
    ];
    const plan = (roomId: string, arrival: string, departure: string) => ({
      roomId,
      arrival,
      departure,
    });

    expect(
      planClash(plan("a", "2027-03-13", "2027-03-16"), "s", bookings, blocks),
    ).toBeNull();
    expect(
      planClash(plan("b", "2027-03-14", "2027-03-16"), "s", bookings, blocks),
    ).toBe("Emma");
    expect(
      planClash(plan("b", "2027-03-12", "2027-03-15"), "s", bookings, blocks),
    ).toBeNull();
    expect(
      planClash(plan("c", "2027-03-12", "2027-03-14"), "s", bookings, blocks),
    ).toBe("a block (Maintenance)");
    expect(samePlan(stay, plan("a", "2027-03-12", "2027-03-15"))).toBe(true);
  });
});
