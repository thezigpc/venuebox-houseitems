// The app's single connection to a Bar Games box (see BARGAMES.md).
//
// Off a box (no BG_CORE_URL / BG_GAME_TOKEN env) every call here is a no-op or answers
// "unknown": that's guaranteed by the SDK. An app has no rooms; what the box gets from House
// Items is:
//   - x-houseitems-still-out { count } once a night, when closing time comes with items out;
//   - attention items on the box's Tonight page: items still out at closing, and items that
//     never came back.
// Members are found with bg.members.lookup only ("members": { "lookup": true }, SDK 0.34.0).

import { createBarGames, type BarGames, type AttentionItem, type VenueContext } from "@bargames/sdk/server";
import { log } from "@bargames/gamekit/server";

export const STILL_OUT_EVENT = "x-houseitems-still-out";

export function makeBarGames(opts: { coreUrl?: string; token?: string; defaultName: string; venueTtlMs?: number }): BarGames {
  const bg = createBarGames({ gameId: "houseitems", defaultName: opts.defaultName, coreUrl: opts.coreUrl, token: opts.token, venueTtlMs: opts.venueTtlMs });
  bg.setStatusProvider(() => ({ rooms: [] }));
  return bg;
}

/** The venue context on a box; null standalone or when the box can't be reached. */
export async function venueContext(bg: BarGames): Promise<VenueContext | null> {
  if (!bg.connected) return null;
  try {
    return await bg.venue();
  } catch (err) {
    log.warn("bargames", "venue context unavailable", { err: String(err) });
    return null;
  }
}

/**
 * Whether staff may find members by phone right now: on a box, declared, and switched on by
 * the venue (Settings → Members → "Who can find a member by phone"). Asked at most once a
 * minute; a box that doesn't answer counts as "not now" and is asked again next time.
 */
export function lookupAccess(bg: BarGames, now: () => number, ttlMs = 60_000): { allowed(): Promise<boolean>; forget(): void } {
  let cached: { at: number; value: boolean } | undefined;
  return {
    async allowed() {
      if (!bg.connected) return false;
      if (cached && now() - cached.at < ttlMs) return cached.value;
      try {
        const a = await bg.members.access();
        if (a.box === "unreachable") return false;
        cached = { at: now(), value: a.lookup };
        return a.lookup;
      } catch (err) {
        log.warn("bargames", "members access unavailable", { err: String(err) });
        return false;
      }
    },
    forget() {
      cached = undefined;
    },
  };
}

/**
 * The box's Tonight page: what needs staff now. Sent only when the list changes, a moment
 * after the last change (returning five chargers in a row sends one update, not five).
 */
export function attentionReporter(bg: BarGames, delayMs = 1000): (stillOut: number, unreturned: number) => void {
  let sent = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const plural = (n: number) => `${n} item${n === 1 ? "" : "s"}`;
  return (stillOut, unreturned) => {
    if (!bg.connected) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      const items: AttentionItem[] = [];
      if (stillOut > 0) items.push({ level: "warn", message: `${plural(stillOut)} still out at closing`, count: stillOut, actionPath: "/desk" });
      if (unreturned > 0) items.push({ level: "info", message: `${plural(unreturned)} never came back`, count: unreturned, actionPath: "/admin#unreturned" });
      const key = JSON.stringify(items);
      if (key === sent) return;
      sent = key;
      void bg.setAttention(items).catch((err: unknown) => {
        sent = "";
        log.warn("bargames", "attention update failed", { err: String(err) });
      });
    }, delayMs);
    timer.unref?.();
  };
}
