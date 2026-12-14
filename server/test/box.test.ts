// On a box: finding members by phone (members.lookup only), the closing alert on the box's
// Tonight page, the still-out event, the guest-messaging seam, and the privacy rules.

import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, test } from "node:test";
import type { DeskState, ItemView, LogPage, LookupResult } from "@houseitems/shared";
import { DESK_SCREEN, fakeCore, HOUR, json, MINUTE, RecordingNotifier, SAM, startApp, wait, type FakeCore, type TestApp } from "./helpers.js";

let t: TestApp | undefined;
let core: FakeCore | undefined;
afterEach(async () => {
  await t?.stop();
  await core?.close();
  t = undefined;
  core = undefined;
});

async function onBox(opts: { notifier?: RecordingNotifier } = {}) {
  core = await fakeCore();
  t = await startApp({ coreUrl: core.url, adminPassword: "a staff password", notifier: opts.notifier });
  const token = await t.login();
  const chargers = (await json<{ item: ItemView }>(t.send("POST", "/api/admin/items", { name: "Phone chargers", mode: "counted", owned: 5 }, token))).item;
  return { t, core, token, chargers };
}

test("staff find a member by phone and lend to them: display name and masked number only", async () => {
  const { t, core, token, chargers } = await onBox();
  const s0 = await json<DeskState>(t.get("/api/desk/state", token));
  assert.equal(s0.lookup, true);
  assert.equal(s0.country, "US");

  const r = await json<LookupResult>(t.send("POST", "/api/desk/lookup", { phone: SAM.typed }, token));
  assert.ok(r.found);
  assert.equal(r.member.displayName, "Sam");
  assert.equal(r.member.maskedPhone, SAM.maskedPhone);
  assert.equal(r.member.checkedInRecently, true);
  assert.deepEqual([r.member.out, r.member.unreturned], [0, 0]);
  assert.ok(core.bodies.some((b) => b.startsWith("/internal/members/lookup") && b.includes(SAM.phone)), "the box got E.164");

  const lent = await t.send("POST", "/api/desk/lend", { itemId: chargers.id, lookupId: r.member.lookupId }, token);
  assert.equal(lent.status, 200);
  const s = await json<DeskState>(t.get("/api/desk/state", token));
  assert.deepEqual(s.out[0].who, { name: "Sam", member: true, maskedPhone: SAM.maskedPhone });

  // Sam again: the desk says what Sam has.
  const again = await json<LookupResult>(t.send("POST", "/api/desk/lookup", { phone: SAM.typed }, token));
  assert.ok(again.found && again.member.out === 1);

  // The log names the member but never carries the id or a number to the page.
  const log = await json<LogPage>(t.get("/api/admin/log", token));
  assert.equal(log.entries[0].who, "Sam");
  assert.equal(log.entries[0].member, true);
  assert.equal("memberId" in log.entries[0], false);
});

test("nobody with that number, a bad number, the venue said no, too many lookups", async () => {
  const { t, core, token, chargers } = await onBox();
  let r = await t.send("POST", "/api/desk/lookup", { phone: "828-555-0199" }, token);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { found: false });

  r = await t.send("POST", "/api/desk/lookup", { phone: "12" }, token);
  assert.equal(r.status, 400);
  assert.equal(core.lookups, 1, "a bad number never reaches the box");

  core.limited = true;
  r = await t.send("POST", "/api/desk/lookup", { phone: SAM.typed }, token);
  assert.equal(r.status, 429);
  assert.match((await json<{ error: string }>(r)).error, /type a name/);
  core.limited = false;

  // A lookup id that was never handed out, or ran out, can't lend.
  assert.equal((await t.send("POST", "/api/desk/lend", { itemId: chargers.id, lookupId: "made-up" }, token)).status, 410);
  const found = await json<LookupResult>(t.send("POST", "/api/desk/lookup", { phone: SAM.typed }, token));
  assert.ok(found.found);
  t.clock.now += 11 * MINUTE;
  assert.equal((await t.send("POST", "/api/desk/lend", { itemId: chargers.id, lookupId: found.member.lookupId }, token)).status, 410);

  // The venue switches lookup off: the desk falls back to typed names.
  core.lookup = false;
  t.clock.now += 2 * MINUTE; // past the cached answer
  r = await t.send("POST", "/api/desk/lookup", { phone: SAM.typed }, token);
  assert.equal(r.status, 403);
  assert.equal((await json<DeskState>(t.get("/api/desk/state", token))).lookup, false);
  assert.equal((await t.send("POST", "/api/desk/lend", { itemId: chargers.id, name: "Sam" }, token)).status, 200);
});

test("the desk screen on the box gets in without a password; other screens and views don't", async () => {
  const { t } = await onBox();
  const r = await t.get("/api/desk/state", undefined, DESK_SCREEN);
  assert.equal(r.status, 200);
  assert.deepEqual(await json(t.get("/api/desk/me", undefined, DESK_SCREEN)), { access: "screen" });
  assert.equal((await t.get("/api/desk/state", undefined, { ...DESK_SCREEN, "x-bargames-screen-view": "other" })).status, 401);
  assert.equal((await t.get("/api/desk/state", undefined, { "x-bargames-via": "1" })).status, 401);
  // The desk screen can't reach the admin: settings, the list, the log.
  assert.equal((await t.get("/api/admin/log", undefined, DESK_SCREEN)).status, 401);
  assert.equal((await t.send("POST", "/api/admin/items", { name: "X", mode: "counted", owned: 1 }, undefined, DESK_SCREEN)).status, 401);
});

test("closing on box hours: the Tonight alert, one event a night, the messaging seam, then never came back", async () => {
  const notifier = new RecordingNotifier();
  const { t, core, token, chargers } = await onBox({ notifier });
  core.hours = { open: "16:00", close: "02:00" };

  const found = await json<LookupResult>(t.send("POST", "/api/desk/lookup", { phone: SAM.typed }, token));
  assert.ok(found.found);
  await t.send("POST", "/api/desk/lend", { itemId: chargers.id, lookupId: found.member.lookupId, qty: 2 }, token);
  await t.send("POST", "/api/desk/lend", { itemId: chargers.id, name: "Ann" }, token);

  // 8 PM: open, nothing on Tonight but no alert.
  let s = await json<DeskState>(t.get("/api/desk/state", token));
  assert.equal(s.closing.active, false);
  assert.equal(s.closing.source, "hours");

  // 1:45 AM: last call.
  t.clock.now += 5 * HOUR + 45 * MINUTE;
  s = await json<DeskState>(t.get("/api/desk/state", token));
  assert.equal(s.closing.active, true);
  assert.equal(s.closing.reason, "hours");
  await wait(40);
  await t.bg.flush();
  assert.deepEqual(core.attention, [{ level: "warn", message: "3 items still out at closing", count: 3, actionPath: "/desk" }]);
  const still = core.events.filter((e) => e.type === "x-houseitems-still-out");
  assert.equal(still.length, 1);
  assert.deepEqual(still[0].data, { count: 3 });
  assert.deepEqual(
    notifier.notices.map((n) => [n.reason, n.memberId, n.itemName, n.qty]),
    [["closing", SAM.memberId, "Phone chargers", 2]],
    "only the member is told (Ann has no way to be reached)",
  );

  // Again at 3 AM: no second event.
  t.clock.now += HOUR;
  await t.hi.tick();
  await t.bg.flush();
  assert.equal(core.events.filter((e) => e.type === "x-houseitems-still-out").length, 1);

  // Ann brings hers back; the alert counts 2.
  s = await json<DeskState>(t.get("/api/desk/state", token));
  const ann = s.out.find((l) => l.who.name === "Ann")!;
  await t.send("POST", `/api/desk/loans/${ann.id}/return`, {}, token);
  await wait(40);
  assert.deepEqual(core.attention, [{ level: "warn", message: "2 items still out at closing", count: 2, actionPath: "/desk" }]);

  // 5 AM: a new day. Sam's chargers never came back.
  t.clock.now += 2 * HOUR;
  s = await json<DeskState>(t.get("/api/desk/state", token));
  assert.equal(s.closing.active, false);
  assert.equal(s.unreturned.length, 1);
  await wait(40);
  assert.deepEqual(core.attention, [{ level: "info", message: "2 items never came back", count: 2, actionPath: "/admin#unreturned" }]);
  assert.equal(notifier.notices.at(-1)!.reason, "unreturned");

  // Sam comes back next week: the desk says so.
  const again = await json<LookupResult>(t.send("POST", "/api/desk/lookup", { phone: SAM.typed }, token));
  assert.ok(again.found && again.member.unreturned === 2);
});

test("no phone number is ever kept, logged, sent in an event or shown", async () => {
  const lines: string[] = [];
  const write = process.stdout.write.bind(process.stdout);
  const ewrite = process.stderr.write.bind(process.stderr);
  process.stdout.write = ((c: string | Uint8Array, ...a: never[]) => (lines.push(String(c)), write(c, ...a))) as typeof process.stdout.write;
  process.stderr.write = ((c: string | Uint8Array, ...a: never[]) => (lines.push(String(c)), ewrite(c, ...a))) as typeof process.stderr.write;
  try {
    const { t, core, token, chargers } = await onBox();
    core.hours = { open: "16:00", close: "02:00" };
    const found = await json<LookupResult>(t.send("POST", "/api/desk/lookup", { phone: SAM.typed }, token));
    assert.ok(found.found);
    await t.send("POST", "/api/desk/lookup", { phone: "828-555-0199" }, token);
    await t.send("POST", "/api/desk/lend", { itemId: chargers.id, lookupId: found.member.lookupId }, token);
    t.clock.now += 6 * HOUR;
    const state = await (await t.get("/api/desk/state", token)).text();
    const log = await (await t.get("/api/admin/log", token)).text();
    t.clock.now += 3 * HOUR;
    await t.hi.tick();
    await t.hi.flush();
    await t.bg.flush();

    const files = await readdir(t.dataDir);
    const stored = (await Promise.all(files.filter((f) => !f.endsWith(".tmp")).map((f) => readFile(path.join(t.dataDir, f), "utf8")))).join("\n");
    const toBox = core.bodies.filter((b) => !b.startsWith("/internal/members/lookup")).join("\n");
    for (const [where, text] of [
      ["desk state", state],
      ["log page", log],
      ["data files", stored],
      ["server output", lines.join("")],
      ["events and attention", toBox],
      ["lookup answer", JSON.stringify(found)],
    ] as const) {
      for (const n of ["8285550142", "828-555-0142", "5550142", "555-0142", "5550199", "555-0199"]) assert.equal(text.includes(n), false, `${n} in ${where}`);
    }
  } finally {
    process.stdout.write = write;
    process.stderr.write = ewrite;
  }
});

test("the name on the page is the venue's on a box", async () => {
  const { t } = await onBox();
  assert.deepEqual(await json(t.get("/api/config")), { gameName: "House Items at Test Bar" });
});
