import assert from "node:assert/strict";
import { test } from "node:test";
import type { VenueContext } from "@bargames/sdk/server";
import { dayStart } from "@houseitems/shared";
import { closingState, fallbackCloseAt } from "../src/closing.js";
import { HOUR, MINUTE } from "./helpers.js";

const TZ = "America/New_York";
const venue = (hours?: { open: string; close: string }) =>
  ({
    name: "Test Bar",
    timezone: TZ,
    hoursSupported: true,
    ...(hours ? { hours: Object.fromEntries(["sun", "mon", "tue", "wed", "thu", "fri", "sat"].map((d) => [d, hours])) } : {}),
  }) as unknown as VenueContext["venue"];

// Friday 2026-12-11 in New York: 8 PM is 01:00Z on the 12th.
const at = (local: string) => {
  const [h, m] = local.split(":").map(Number);
  // 4 AM Friday local = 09:00Z; count forward from there.
  const start = Date.parse("2026-12-11T09:00:00Z");
  const mins = ((h * 60 + m - 240 + 1440) % 1440) * MINUTE;
  return start + mins;
};
const base = (now: number) => ({ now, dayStart: dayStart(now, TZ), closeTime: "", leadMinutes: 30 });

test("the day starts at 4 AM venue time", () => {
  assert.equal(dayStart(at("20:00"), TZ), Date.parse("2026-12-11T09:00:00Z"));
  assert.equal(dayStart(at("01:30"), TZ), Date.parse("2026-12-11T09:00:00Z"));
});

test("box hours: open, last call, closed after, before opening", () => {
  const v = venue({ open: "16:00", close: "02:00" });
  const open = closingState({ ...base(at("20:00")), venue: v });
  assert.equal(open.active, false);
  assert.equal(open.source, "hours");
  assert.equal(open.closesAt, new Date(at("02:00")).toISOString());

  const lastCall = closingState({ ...base(at("01:31")), venue: v });
  assert.equal(lastCall.active, true);
  assert.equal(lastCall.reason, "hours");

  const closed = closingState({ ...base(at("03:00")), venue: v });
  assert.equal(closed.active, true, "still closing after the doors shut, until 4 AM");

  // 10 AM: a new day, the venue hasn't opened yet.
  const morning = closingState({ ...base(at("10:00")), venue: v });
  assert.equal(morning.active, false);
});

test("no box hours: the app's own closing time, with the lead", () => {
  const s = (local: string) => closingState({ ...base(at(local)), venue: venue(), closeTime: "02:00" });
  assert.equal(s("20:00").active, false);
  assert.equal(s("20:00").source, "time");
  assert.equal(s("20:00").closesAt, new Date(at("02:00")).toISOString());
  assert.equal(s("01:29").active, false);
  assert.equal(s("01:30").active, true);
  assert.equal(s("01:30").reason, "time");
  assert.equal(s("03:59").active, true);
});

test("box hours win over the app's own time", () => {
  const s = closingState({ ...base(at("23:45")), venue: venue({ open: "16:00", close: "00:00" }), closeTime: "02:00" });
  assert.equal(s.source, "hours");
  assert.equal(s.active, true);
});

test("nothing set: only the staff's button", () => {
  const now = at("23:00");
  const none = closingState({ ...base(now) });
  assert.deepEqual(none, { active: false, manual: false, source: "none" });
  const pressed = closingState({ ...base(now), manualAt: now - 5 * MINUTE });
  assert.equal(pressed.active, true);
  assert.equal(pressed.reason, "staff");
  assert.equal(pressed.manual, true);
  // Yesterday's press doesn't count.
  const old = closingState({ ...base(now), manualAt: now - 20 * HOUR });
  assert.equal(old.active, false);
});

test("fallback close time: 04:00 means the end of the day", () => {
  const start = Date.parse("2026-12-11T09:00:00Z");
  assert.equal(fallbackCloseAt(start, "04:00"), start + 24 * HOUR);
  assert.equal(fallbackCloseAt(start, "05:00"), start + HOUR);
  assert.equal(fallbackCloseAt(start, ""), undefined);
});
