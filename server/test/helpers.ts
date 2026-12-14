// Test helpers: an in-process app on a free port with its own data dir and its own clock, and a
// pretend box core (venue, hours, events, attention, members lookup).

import { mkdtempSync, rmSync } from "node:fs";
import http, { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { createApp, type HouseItemsApp } from "../src/app.js";
import { makeBarGames } from "../src/bargames.js";
import type { BarGames } from "@bargames/sdk/server";
import type { GuestNotice, GuestNotifier } from "../src/notifier.js";

// Standalone "today" is the server's own time zone: pin it, so 8 PM is 8 PM on any PC.
process.env.TZ = "America/New_York";

export const TOKEN = "test-token";
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** Sam is a member by phone, (828) 555-0142. */
export const SAM = { phone: "+18285550142", typed: "828-555-0142", memberId: "a1b2c3d4e5f60718", displayName: "Sam", maskedPhone: "(•••) •••-0142" };

export interface FakeCore {
  url: string;
  events: { type: string; data?: Record<string, unknown> }[];
  /** The last attention list sent. */
  attention: unknown[] | undefined;
  /** Every request body the app sent the core, as text: for leak checks. */
  bodies: string[];
  /** The venue switched "find a member by phone" on for the app. */
  lookup: boolean;
  /** The box answers 429 to lookups. */
  limited: boolean;
  /** The venue's business hours, the same every day; undefined: not set. */
  hours?: { open: string; close: string };
  lookups: number;
  close(): Promise<void>;
}

export async function fakeCore(): Promise<FakeCore> {
  const core: FakeCore = { url: "", events: [], attention: undefined, bodies: [], lookup: true, limited: false, lookups: 0, close: async () => undefined };
  const srv = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return void res.writeHead(401).end();
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      if (body) core.bodies.push(`${req.url} ${body}`);
      const json = () => (body ? (JSON.parse(body) as Record<string, unknown>) : {});
      const send = (status: number, out: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(out));
      };
      const p = new URL(req.url ?? "/", "http://x").pathname;
      if (p === "/internal/members/access") return send(200, { read: false, manage: false, points: false, lookup: core.lookup });
      if (p === "/internal/members/lookup") {
        core.lookups++;
        if (!core.lookup) return send(403, { error: "The venue hasn't allowed this app to look members up." });
        if (core.limited) return send(429, { error: "too many lookups" });
        const b = json();
        if (b.phone === SAM.phone) return send(200, { member: { memberId: SAM.memberId, displayName: SAM.displayName, maskedPhone: SAM.maskedPhone, checkedInRecently: true } });
        return send(200, { member: null });
      }
      if (p === "/internal/venue") {
        const theme = { colors: { background: "#0b2a2a", surface: "#12403f", text: "#f2fffd", primary: "#ff4fa3", accent: "#ffd23f" } };
        return send(200, {
          protocol: 1,
          venue: {
            name: "Test Bar",
            theme,
            playUrl: "https://play.testbar.example",
            timezone: "America/New_York",
            hoursSupported: true,
            country: "US",
            ...(core.hours ? { hours: Object.fromEntries(["sun", "mon", "tue", "wed", "thu", "fri", "sat"].map((d) => [d, core.hours])) } : {}),
          },
          game: { id: "houseitems", displayName: "House Items at Test Bar", theme, publicUrl: "https://play.testbar.example/houseitems" },
          standalone: false,
          generatedAt: new Date().toISOString(),
        });
      }
      if (p === "/internal/events") {
        const b = json();
        for (const e of (Array.isArray(b.events) ? b.events : [b]) as FakeCore["events"]) core.events.push(e);
        return void res.writeHead(204).end();
      }
      if (p === "/internal/attention") {
        core.attention = json().items as unknown[];
        return void res.writeHead(204).end();
      }
      if (p === "/internal/venue-password") return send(200, { ok: json().password === "box-password" });
      res.writeHead(404).end();
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  core.url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  core.close = () => new Promise((r) => srv.close(() => r()));
  return core;
}

/** Records what the app would tell guests (the messaging seam). */
export class RecordingNotifier implements GuestNotifier {
  notices: GuestNotice[] = [];
  notify(n: GuestNotice) {
    this.notices.push(n);
  }
}

export interface TestApp {
  url: string;
  hi: HouseItemsApp;
  bg: BarGames;
  dataDir: string;
  clock: { now: number };
  get(path: string, token?: string, headers?: Record<string, string>): Promise<Response>;
  send(method: string, path: string, body: unknown, token?: string, headers?: Record<string, string>): Promise<Response>;
  /** Sets the admin password up (standalone) or signs in, and returns a session token. */
  login(): Promise<string>;
  /** Stops the app; `keepData` leaves its data folder for a restart. */
  stop(keepData?: boolean): Promise<void>;
}

export const json = async <T = Record<string, unknown>>(r: Response | Promise<Response>) => (await (await r).json()) as T;

/** 8 PM in New York on a Friday. */
export const FRIDAY_8PM = Date.parse("2026-12-12T01:00:00Z");

/** The gateway's headers for a box screen staff gave the desk view (signed by the box in real life). */
export const DESK_SCREEN = { "x-bargames-via": "1", "x-bargames-screen": "local:HDMI-A-2", "x-bargames-screen-name": "Bar", "x-bargames-screen-touch": "1", "x-bargames-screen-view": "desk" };

export async function startApp(
  opts: { coreUrl?: string; adminPassword?: string; dataDir?: string; now?: number; notifier?: GuestNotifier; clientDist?: string; basePath?: string } = {},
): Promise<TestApp> {
  const dataDir = opts.dataDir ?? mkdtempSync(path.join(os.tmpdir(), "houseitems-test-"));
  const clock = { now: opts.now ?? FRIDAY_8PM };
  const bg = makeBarGames({ defaultName: "House Items", coreUrl: opts.coreUrl ?? "", token: opts.coreUrl ? TOKEN : "", venueTtlMs: 0 });
  const hi = await createApp({
    dataDir,
    bg,
    adminPassword: opts.adminPassword,
    now: () => clock.now,
    notifier: opts.notifier,
    clientDist: opts.clientDist,
    basePath: opts.basePath,
    attentionDelayMs: 5,
    tickMs: 60 * MINUTE,
  });
  const server: Server = createServer(hi.app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const auth = (token?: string): Record<string, string> => (token ? { authorization: `Bearer ${token}` } : {});
  let staffToken = "";
  const t: TestApp = {
    url,
    hi,
    bg,
    dataDir,
    clock,
    get: (p, token, headers = {}) => fetch(url + p, { headers: { ...auth(token), ...headers } }),
    send: (method, p, body, token, headers = {}) =>
      fetch(url + p, { method, headers: { "content-type": "application/json", ...auth(token), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }),
    async login() {
      if (staffToken) return staffToken;
      const pw = opts.adminPassword ?? "correct horse battery";
      if (!opts.adminPassword) {
        const r = await json<{ token?: string }>(t.send("POST", "/api/admin/setup", { password: pw }));
        if (r.token) return (staffToken = r.token);
      }
      const l = await json<{ token?: string; error?: string }>(t.send("POST", "/api/admin/login", { password: pw }));
      if (!l.token) throw new Error(`login failed: ${l.error}`);
      return (staffToken = l.token);
    },
    async stop(keepData = false) {
      hi.close();
      await hi.flush();
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      if (!opts.dataDir && !keepData) rmSync(dataDir, { recursive: true, force: true });
    },
  };
  return t;
}

export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
