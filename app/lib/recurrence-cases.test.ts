import { afterEach, expect, it, vi } from "vitest";
import cases from "../../core/tests/recurrence-cases.json";
import { calculateNextOccurrence, getLogicalDayStart } from "./recurrence";

// The core schedules routines and the calendar here draws them, so the same date
// rules exist in Rust and in TypeScript. Both run these cases (the other side is
// core/src/recurrence.rs). Change one and the other has to follow.
afterEach(() => {
  vi.useRealTimers();
});

it("agrees with the core on every shared case", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  for (const c of cases) {
    vi.setSystemTime(c.now);
    const opts = {
      utcOffsetMinutes: c.day.offset,
      spawnMinutes: c.day.spawn,
      turnoverMinutes: c.day.turnover,
    };
    const r = c.routine as {
      frequency: Parameters<typeof calculateNextOccurrence>[0];
      daysOfWeek?: number[];
      dayOfMonth?: number;
      month?: number;
      dayOfYear?: number;
    };
    const next = calculateNextOccurrence(
      r.frequency,
      r.daysOfWeek,
      r.dayOfMonth,
      r.month,
      r.dayOfYear,
      opts
    );
    expect({ next, start: getLogicalDayStart(c.now, opts) }, JSON.stringify(c)).toEqual({
      next: c.next,
      start: c.start,
    });
  }
  expect(cases.length).toBeGreaterThan(200);
});
