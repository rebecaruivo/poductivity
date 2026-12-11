import { describe, expect, it } from "vitest";
import {
  computeWindow,
  isDue,
  parseSince,
  withinWindow,
} from "../src/util/dates.ts";

describe("dates", () => {
  const now = new Date("2026-06-15T12:00:00.000Z");

  it("parses relative and absolute since values", () => {
    expect(parseSince("14d", now).toISOString()).toBe("2026-06-01T12:00:00.000Z");
    expect(parseSince("2w", now).toISOString()).toBe("2026-06-01T12:00:00.000Z");
    expect(parseSince("2026-06-10", now).toISOString()).toBe("2026-06-10T00:00:00.000Z");
    expect(() => parseSince("nonsense", now)).toThrow();
  });

  it("uses the lookback on first run and clamps to 30 days", () => {
    const first = computeWindow(null, 7, now);
    expect(first.start.toISOString()).toBe("2026-06-08T12:00:00.000Z");
    expect(first.clamped).toBe(false);

    const clamped = computeWindow(null, 90, now);
    expect(clamped.start.toISOString()).toBe("2026-05-16T12:00:00.000Z");
    expect(clamped.clamped).toBe(true);
  });

  it("applies a one day overlap to the last checkpoint", () => {
    const window = computeWindow("2026-06-12T09:00:00.000Z", 7, now);
    expect(window.start.toISOString()).toBe("2026-06-11T09:00:00.000Z");
    expect(window.end.toISOString()).toBe(now.toISOString());
  });

  it("computes cadence against local time", () => {
    const lastRun = new Date(2026, 0, 1, 10, 0).toISOString();
    expect(isDue(lastRun, 3, "07:00", new Date(2026, 0, 4, 6, 59))).toBe(false);
    expect(isDue(lastRun, 3, "07:00", new Date(2026, 0, 4, 7, 1))).toBe(true);
    expect(isDue(null, 3, "07:00", new Date(2026, 0, 4, 7, 1))).toBe(true);
  });

  it("keeps undated items and applies a one day tolerance", () => {
    const window = computeWindow(null, 3, now);
    expect(withinWindow(null, window)).toBe(true);
    expect(withinWindow("2026-06-12T13:00:00.000Z", window)).toBe(true);
    expect(withinWindow("2026-06-01T13:00:00.000Z", window)).toBe(false);
  });
});
