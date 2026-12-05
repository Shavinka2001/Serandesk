import { describe, expect, it } from "vitest";
import {
  addDays,
  daysOf,
  freeNights,
  headingFor,
  isIsoDate,
  newBookingHref,
  nightsInView,
  occupancy,
  percent,
  placeBar,
  rangeLabel,
  startFor,
  stayState,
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
