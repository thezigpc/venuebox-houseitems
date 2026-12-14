// The HTTP app. Built by a function so tests can run it in-process with their own data dir.
//
// Public: /health, /api/config (the name).
// Desk:   /api/desk/*  lending and returning, closing time, finding a member by phone. For
//         signed-in staff, and for a box screen staff gave the "desk" view (bargames.json
//         "views"; the box signs which view a screen has, so it needs no password).
// Admin:  /api/admin/* behind the kit's admin sign-in (box staff sign-in, the box's password, or
//         the app's own password standalone): the item list, shelf changes, settings, the log.
//
// Phone numbers: staff type one at the desk, the server reads it as E.164 and asks the box who
// it is (bg.members.lookup). The number is never stored, logged, put in an event or sent back;
// the box's answer has it masked. A guest never sees anything here: every route that names a
// borrower is staff-only.

import { randomBytes } from "node:crypto";
import express, { type Request, type Response } from "express";
import { MemberError } from "@bargames/sdk";
import type { BarGames } from "@bargames/sdk/server";
import type { MemberLookup } from "@bargames/sdk";
import { adminRouter, bearerToken, createAdminAuth, createJsonStore, log, serveSpa, type AdminAuth } from "@bargames/gamekit/server";
import { existsSync } from "node:fs";
import path from "node:path";
import {
  BORROWER_MAX,
  cleanItemInput,
  cleanItemPatch,
  cleanSettings,
  cleanText,
  dayStart,
  DEFAULT_COUNTRY,
  DEFAULT_NAME,
  isCountry,
  LOG_DAYS,
  parsePhone,
  settingsFromStored,
  type Borrower,
  type ClosingView,
  type DeskAccess,
  type DeskState,
  type LendRequest,
  type LogPage,
  type Loan,
  type LookupResult,
  type NameCheck,
  type PublicConfig,
  type Settings,
} from "@houseitems/shared";
import { attentionReporter, lookupAccess, STILL_OUT_EVENT, venueContext } from "./bargames.js";
import { closingState } from "./closing.js";
import { Ledger, LedgerError } from "./ledger.js";
import { LogBook } from "./logBook.js";
import { noGuestMessaging, type GuestNotice, type GuestNotifier } from "./notifier.js";

export interface AppOptions {
  dataDir: string;
  bg: BarGames;
  adminPassword?: string;
  /** GAME_NAME env (standalone default name). */
  gameName?: string;
  clientDist?: string;
  /** Path prefix the page runs under (SDK 0.10.0), e.g. "/houseitems". Default: bg.basePath. */
  basePath?: string;
  /** Clock, for tests. */
  now?: () => number;
  /** How often closing time, the night's end and the attention list are checked (default 30 s). */
  tickMs?: number;
  /** SEAM: telling the guest. Nobody is told until the platform has messaging. */
  notifier?: GuestNotifier;
  /** How long the box's attention list waits for more changes (default 1 s). */
  attentionDelayMs?: number;
}

export interface HouseItemsApp {
  app: express.Express;
  ledger: Ledger;
  log: LogBook;
  auth: AdminAuth;
  getSettings(): Settings;
  /** Checks the night's end, closing time and the box's attention list now. */
  tick(): Promise<ClosingView>;
  /** Waits for files being written. */
  flush(): Promise<unknown>;
  close(): void;
}

const SETTINGS_FILE = "settings.json";
const STATE_FILE = "state.json";
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** A found member stays on the desk this long before it has to be looked up again. */
const LOOKUP_TTL = 10 * MINUTE;
const LOG_LIMIT = 200;
/** The view id in bargames.json "views": the lending desk on a box screen. */
export const DESK_VIEW = "desk";

interface DayState {
  /** When staff pressed "We're closing" (only today's counts). */
  manualAt?: number;
  /** The day (its 4 AM start) the still-out event went for, so it goes once a night. */
  eventDay?: number;
}

/** Async route errors go to Express instead of becoming unhandled rejections. */
const safe =
  (fn: (req: Request, res: Response) => Promise<void> | void) =>
  (req: Request, res: Response, next: (err?: unknown) => void) => {
    try {
      void Promise.resolve(fn(req, res)).catch(next);
    } catch (err) {
      next(err);
    }
  };

export async function createApp(o: AppOptions): Promise<HouseItemsApp> {
  const bg = o.bg;
  const now = o.now ?? Date.now;
  const json = createJsonStore(o.dataDir);
  const notifier = o.notifier ?? noGuestMessaging;

  let settings = settingsFromStored(await json.read(SETTINGS_FILE));
  let day: DayState = ((await json.read(STATE_FILE)) as DayState | null) ?? {};
  let savingDay: Promise<unknown> = Promise.resolve();
  const saveDay = () => {
    const snapshot = { ...day };
    savingDay = savingDay.then(() => json.write(STATE_FILE, snapshot)).catch((err: unknown) => log.error("state", "could not save", { err: String(err) }));
  };

  const book = new LogBook(o.dataDir);
  await book.init();
  const ledger = new Ledger(json, book, now);
  await ledger.init();

  const auth = createAdminAuth({
    store: json,
    envPassword: o.adminPassword ?? "",
    saltFormat: "bytes",
    // Standalone behind Cloudflare a whole venue shares one public IP, so a per-IP lockout
    // would let any guest lock the staff out; on a box each device has its own address.
    failsAllowed: bg.connected ? undefined : Number.POSITIVE_INFINITY,
    venuePassword: (pw, ip) => bg.checkVenuePassword(pw, ip),
    onBox: bg.connected,
  });
  await auth.init();

  const access = lookupAccess(bg, now);
  const attention = attentionReporter(bg, o.attentionDelayMs);

  /** Members found at the desk, by a one-off id: the lend refers to it, so the page can't name anyone else. */
  const found = new Map<string, { member: MemberLookup; until: number }>();
  const pruneFound = () => {
    for (const [k, v] of found) if (v.until <= now()) found.delete(k);
  };

  const country = async (): Promise<string> => {
    if (settings.country) return settings.country;
    const c = (await venueContext(bg))?.venue.country;
    return c && isCountry(c) ? c : DEFAULT_COUNTRY;
  };
  const displayName = async () => (await venueContext(bg))?.game.displayName || settings.name || o.gameName || DEFAULT_NAME;

  // ----------------------------------------------------------------- the night
  async function tick(): Promise<ClosingView> {
    const ctx = await venueContext(bg);
    const start = dayStart(now(), ctx?.venue.timezone || undefined);
    for (const l of ledger.rollover(start)) {
      log.info("loans", "never came back", { loan: l.id, item: l.itemId });
      await tell("unreturned", l);
    }
    const closing = closingState({ now: now(), dayStart: start, manualAt: day.manualAt, venue: ctx?.venue, closeTime: settings.closeTime, leadMinutes: settings.leadMinutes });
    const stillOut = closing.active ? ledger.count("out") : 0;
    if (stillOut > 0 && day.eventDay !== start) {
      day = { ...day, eventDay: start };
      saveDay();
      log.info("loans", "still out at closing", { count: stillOut, reason: closing.reason });
      // A number only: never who has what.
      bg.emit({ type: STILL_OUT_EVENT, data: { count: stillOut } });
      for (const l of ledger.outLoans()) await tell("closing", l);
    }
    attention(stillOut, ledger.count("unreturned"));
    return closing;
  }

  /** SEAM: the notifier gets the member id and the item, never contact. A failure never stops the desk. */
  async function tell(reason: GuestNotice["reason"], l: Loan): Promise<void> {
    if (l.who.kind !== "member") return;
    const v = ledger.loanView(l);
    try {
      await notifier.notify({ reason, memberId: l.who.memberId, itemName: v.itemName, ...(v.tagLabel ? { tagLabel: v.tagLabel } : {}), qty: l.qty, outAt: l.outAt });
    } catch (err) {
      log.warn("notify", "telling the guest failed", { loan: l.id, err: String(err) });
    }
  }

  const ticker = setInterval(() => void tick().catch((err: unknown) => log.error("tick", "failed", { err: String(err) })), o.tickMs ?? 30_000);
  ticker.unref();
  const sweeper = setInterval(() => {
    pruneFound();
    void book.prune(now() - LOG_DAYS * DAY).then((n) => n && log.info("log", "removed old entries", { removed: n, days: LOG_DAYS }));
  }, 60 * MINUTE);
  sweeper.unref();
  const gone = await book.prune(now() - LOG_DAYS * DAY);
  if (gone) log.info("log", "removed old entries", { removed: gone, days: LOG_DAYS });

  const basePath = o.basePath ?? bg.basePath;
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", false);

  // Bar Games: /__bargames/* (venue.json, theme.css, status). Before the SPA catch-all.
  app.use(bg.middleware());

  app.get("/health", (_req, res) => void res.json({ ok: true }));

  app.get(
    "/api/config",
    safe(async (_req, res) => {
      const body: PublicConfig = { gameName: await displayName() };
      res.set("Cache-Control", "no-cache");
      res.json(body);
    }),
  );

  // ----------------------------------------------------------------- the desk
  const deskAccess = (req: Request): "staff" | "screen" | undefined =>
    auth.isValidSession(bearerToken(req)) ? "staff" : bg.screen(req)?.view === DESK_VIEW ? "screen" : undefined;

  const desk = express.Router();
  desk.use(express.json({ limit: "16kb" }));
  desk.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  desk.get("/me", (req, res) => {
    const body: DeskAccess = { access: deskAccess(req) ?? null };
    res.json(body);
  });
  desk.use((req, res, next) => {
    const who = deskAccess(req);
    if (!who) return void res.status(401).json({ ok: false, error: "Staff only. Sign in to use the lending desk." });
    res.locals.by = who === "staff" ? "staff" : `screen:${bg.screen(req)!.id}`;
    next();
  });

  const deskState = async (): Promise<DeskState> => {
    const closing = await tick();
    return {
      items: ledger.itemViews(),
      out: ledger.loanViews("out"),
      unreturned: ledger.loanViews("unreturned"),
      closing,
      lookup: await access.allowed(),
      country: await country(),
      now: new Date(now()).toISOString(),
    };
  };

  desk.get(
    "/state",
    safe(async (_req, res) => void res.json(await deskState())),
  );

  // Staff typed a number: who is it? One lookup per press of "Find", never per keystroke (the
  // box allows 30 a minute and 20 misses in ten minutes).
  desk.post(
    "/lookup",
    safe(async (req, res) => {
      if (!(await access.allowed())) {
        const body: LookupResult = { found: false, error: "Finding members by phone isn't switched on for House Items. Type the guest's name instead." };
        return void res.status(403).json(body);
      }
      const phone = parsePhone(String(req.body?.phone ?? ""), await country());
      if (!phone) return void res.status(400).json({ found: false, error: "That isn't a phone number. Check it, or type a name instead." } satisfies LookupResult);
      let member: MemberLookup | undefined;
      try {
        member = await bg.members.lookup({ phone });
      } catch (err) {
        if (err instanceof MemberError && err.status === 429)
          return void res.status(429).json({ found: false, error: "Too many lookups just now. Wait a few minutes, or type a name." } satisfies LookupResult);
        if (err instanceof MemberError && err.status === 403) {
          access.forget();
          return void res.status(403).json({ found: false, error: "The venue hasn't let House Items find members. Type the guest's name instead." } satisfies LookupResult);
        }
        throw err;
      }
      if (!member) return void res.json({ found: false } satisfies LookupResult);
      pruneFound();
      const lookupId = randomBytes(12).toString("hex");
      found.set(lookupId, { member, until: now() + LOOKUP_TTL });
      const h = ledger.holdings({ memberId: member.memberId });
      const body: LookupResult = {
        found: true,
        member: {
          lookupId,
          displayName: member.displayName,
          ...(member.maskedPhone ? { maskedPhone: member.maskedPhone } : {}),
          checkedInRecently: member.checkedInRecently,
          out: h.out,
          unreturned: h.unreturned,
        },
      };
      res.json(body);
    }),
  );

  // A typed name: does someone by that name already have things?
  desk.post("/name-check", (req, res) => {
    const name = cleanText(req.body?.name, BORROWER_MAX);
    const body: NameCheck = name ? ledger.holdings({ name }) : { out: 0, unreturned: 0 };
    res.json(body);
  });

  desk.post(
    "/lend",
    safe(async (req, res) => {
      const b = (req.body ?? {}) as LendRequest;
      let who: Borrower;
      if (b.lookupId !== undefined) {
        const f = typeof b.lookupId === "string" ? found.get(b.lookupId) : undefined;
        if (!f || f.until <= now()) return void res.status(410).json({ ok: false, error: "Look the guest up again: that was a while ago." });
        who = { kind: "member", memberId: f.member.memberId, displayName: f.member.displayName, ...(f.member.maskedPhone ? { maskedPhone: f.member.maskedPhone } : {}) };
      } else {
        who = { kind: "name", name: String(b.name ?? "") };
      }
      const qty = b.qty === undefined ? undefined : Number(b.qty);
      const loan = ledger.lend({ itemId: String(b.itemId ?? ""), tagId: typeof b.tagId === "string" ? b.tagId : undefined, qty, who, note: typeof b.note === "string" ? b.note : undefined }, res.locals.by);
      log.info("loans", "lent", { loan: loan.id, item: loan.itemId, qty: loan.qty, member: who.kind === "member", by: res.locals.by });
      res.json({ ok: true, loan: ledger.loanView(loan), state: await deskState() });
    }),
  );

  desk.post(
    "/loans/:id/return",
    safe(async (req, res) => {
      const loan = ledger.returnLoan(req.params.id, res.locals.by);
      log.info("loans", "returned", { loan: loan.id, late: loan.state === "unreturned", by: res.locals.by });
      res.json({ ok: true, state: await deskState() });
    }),
  );

  desk.post(
    "/loans/:id/lost",
    safe(async (req, res) => {
      const loan = ledger.loseLoan(req.params.id, res.locals.by);
      log.info("loans", "written off as lost", { loan: loan.id, by: res.locals.by });
      res.json({ ok: true, state: await deskState() });
    }),
  );

  desk.post(
    "/closing",
    safe(async (req, res) => {
      const on = req.body?.on === true;
      day = { ...day, manualAt: on ? now() : undefined };
      saveDay();
      log.info("closing", on ? "staff said we're closing" : "staff took closing back", { by: res.locals.by });
      res.json({ ok: true, state: await deskState() });
    }),
  );

  app.use("/api/desk", desk);

  // ----------------------------------------------------------------- admin
  // Staff signed in to the venue box's admin get a session without the password (SDK 0.7.0).
  const admin = adminRouter({ auth, clientIp: (req) => bg.clientIp(req), trusted: (req) => bg.isStaff(req) });
  admin.use(express.json({ limit: "64kb" }));
  admin.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    res.locals.by = "staff";
    next();
  });

  admin.post(
    "/items",
    safe(async (req, res) => {
      const input = cleanItemInput(req.body);
      if (!input.ok) return void res.status(400).json({ ok: false, error: input.error });
      const it = ledger.createItem(input.value);
      log.info("items", "added", { item: it.id, mode: it.mode });
      res.json({ ok: true, item: ledger.itemView(it) });
    }),
  );

  admin.patch(
    "/items/:id",
    safe(async (req, res) => {
      const patch = cleanItemPatch(req.body);
      if (!patch.ok) return void res.status(400).json({ ok: false, error: patch.error });
      const it = ledger.patchItem(req.params.id, patch.value);
      res.json({ ok: true, item: ledger.itemView(it) });
    }),
  );

  admin.delete(
    "/items/:id",
    safe(async (req, res) => {
      ledger.deleteItem(req.params.id);
      log.info("items", "removed", { item: req.params.id });
      res.json({ ok: true });
    }),
  );

  admin.post(
    "/items/:id/tags/:tagId",
    safe(async (req, res) => {
      const status = req.body?.status;
      if (status !== "ok" && status !== "lost" && status !== "retired") return void res.status(400).json({ ok: false, error: "Lost, found or retired?" });
      const it = ledger.setTag(req.params.id, req.params.tagId, status, "staff");
      res.json({ ok: true, item: ledger.itemView(it) });
    }),
  );

  admin.post(
    "/items/:id/lost",
    safe(async (req, res) => {
      const it = ledger.shelfLost(req.params.id, Number(req.body?.delta), "staff");
      res.json({ ok: true, item: ledger.itemView(it) });
    }),
  );

  admin.post(
    "/items/:id/write-off",
    safe(async (req, res) => {
      const it = ledger.writeOffLost(req.params.id, "staff");
      res.json({ ok: true, item: ledger.itemView(it) });
    }),
  );

  admin.get(
    "/settings",
    safe(async (_req, res) => void res.json({ settings, venueCountry: (await venueContext(bg))?.venue.country ?? null, onBox: bg.connected })),
  );

  admin.put(
    "/settings",
    safe(async (req, res) => {
      const r = cleanSettings(req.body);
      if (!r.ok) return void res.status(400).json({ ok: false, error: r.error });
      settings = r.value;
      await json.write(SETTINGS_FILE, settings);
      void tick();
      res.json({ ok: true, settings });
    }),
  );

  admin.get("/log", (req, res) => {
    const r = book.search(String(req.query.q ?? "").slice(0, 60), LOG_LIMIT);
    const body: LogPage = {
      total: r.total,
      entries: r.entries.map(({ at, memberId, ...e }) => ({ ...e, at: new Date(at).toISOString(), member: !!memberId })),
    };
    res.json(body);
  });

  app.use("/api/admin", admin);
  app.use("/api", (_req, res) => void res.status(404).json({ ok: false, error: "Not found." }));

  // ----------------------------------------------------------------- client
  const hasClient = !!o.clientDist && existsSync(path.join(o.clientDist, "index.html"));
  if (hasClient) serveSpa(app, { dist: o.clientDist!, basePath });
  else log.warn("boot", "client build not found; serving the API only", { path: o.clientDist });

  app.use((err: unknown, _req: Request, res: Response, _next: (e?: unknown) => void) => {
    if (res.headersSent) return;
    if (err instanceof LedgerError) return void res.status(err.status).json({ ok: false, error: err.message });
    if (err instanceof MemberError) {
      // Never the request body: it may hold a phone number.
      log.warn("members", "the box refused", { status: err.status });
      return void res.status(err.status === 503 ? 503 : 502).json({ ok: false, error: "The box didn't answer. Try again, or type a name." });
    }
    const status = (err as { status?: number; statusCode?: number }).status ?? (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) log.error("http", "request failed", { err: String(err) });
    res.status(status).json({ ok: false, error: status === 404 ? "Not found." : status === 400 ? "That request didn't make sense." : "Something went wrong." });
  });

  void tick().catch((err: unknown) => log.error("tick", "failed", { err: String(err) }));

  return {
    app,
    ledger,
    log: book,
    auth,
    getSettings: () => settings,
    tick,
    flush: () => Promise.all([ledger.flush(), savingDay]),
    close: () => {
      clearInterval(ticker);
      clearInterval(sweeper);
      auth.close();
    },
  };
}
