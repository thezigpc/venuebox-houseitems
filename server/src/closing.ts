// When is it closing time? One pure function, so the rules are easy to test:
//
//  1. The box's business hours (SDK 0.24.0), when the venue set them: closing starts
//     `leadMinutes` before the close and lasts until the venue's day ends (4 AM).
//  2. Otherwise the app's own closing time ("02:00", venue time), the same way.
//  3. Staff can press "We're closing" at any time; it lasts until the day ends.
//
// The owner's choice (2026-12-14): with no hours on the box, the button and the optional
// fallback time both work.

import { venueOpen } from "@bargames/sdk";
import type { VenueContext } from "@bargames/sdk/server";
import type { ClosingView } from "@houseitems/shared";
import { DAY_START_HOUR } from "@houseitems/shared";

const MINUTE = 60_000;
/** How finely to look back for "the venue was open earlier tonight". */
const STEP = 10 * MINUTE;

export interface ClosingInput {
  now: number;
  /** The start of the venue's day (4 AM local), epoch ms. */
  dayStart: number;
  /** When staff pressed "We're closing" (any day; only today's counts). */
  manualAt?: number;
  /** ctx.venue on a box; undefined standalone. */
  venue?: VenueContext["venue"];
  /** The app's fallback, "HH:MM" or "". */
  closeTime: string;
  leadMinutes: number;
}

/** The fallback closing time tonight: the first HH:MM after the day started (4 AM). */
export function fallbackCloseAt(dayStart: number, closeTime: string): number | undefined {
  const m = /^(\d\d):(\d\d)$/.exec(closeTime);
  if (!m) return undefined;
  const minutes = Number(m[1]) * 60 + Number(m[2]);
  let after = (minutes - DAY_START_HOUR * 60 + 1440) % 1440;
  // "04:00" closes at the end of the day, not the moment it starts.
  if (after === 0) after = 1440;
  return dayStart + after * MINUTE;
}

export function closingState(i: ClosingInput): ClosingView {
  const manual = i.manualAt !== undefined && i.manualAt >= i.dayStart && i.manualAt <= i.now;
  const lead = i.leadMinutes * MINUTE;
  const view = (source: ClosingView["source"], byTime: boolean, closesAt?: number): ClosingView => {
    const active = byTime || manual;
    return {
      active,
      ...(active ? { reason: byTime ? (source === "hours" ? "hours" : "time") : "staff" } : {}),
      ...(closesAt !== undefined ? { closesAt: new Date(closesAt).toISOString() } : {}),
      manual,
      source,
    };
  };

  const hours = i.venue ? venueOpen(i.venue, i.now) : undefined;
  if (hours?.known) {
    if (hours.open) {
      const closesAt = hours.closesAt ? Date.parse(hours.closesAt) : undefined;
      return view("hours", closesAt !== undefined && closesAt - i.now <= lead, closesAt);
    }
    // Closed now: closing time has come if the venue was open earlier today.
    for (let t = i.now - STEP; t >= i.dayStart; t -= STEP) {
      const then = venueOpen(i.venue!, t);
      if (then.open) return view("hours", true, then.closesAt ? Date.parse(then.closesAt) : undefined);
    }
    return view("hours", false);
  }

  const at = fallbackCloseAt(i.dayStart, i.closeTime);
  if (at !== undefined) return view("time", i.now >= at - lead, at);
  return view("none", false);
}
