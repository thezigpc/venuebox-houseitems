// Lending at the desk, standalone (no box): items, loans, the night ending, the inventory side,
// who may use the desk.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, test } from "node:test";
import type { DeskState, ItemView, LogPage } from "@houseitems/shared";
import { DAY, DESK_SCREEN, HOUR, json, startApp, type TestApp } from "./helpers.js";

let t: TestApp | undefined;
afterEach(async () => {
  await t?.stop();
  t = undefined;
});

async function setup() {
  t = await startApp();
  const token = await t.login();
  const chargers = (await json<{ item: ItemView }>(t.send("POST", "/api/admin/items", { name: "Phone chargers", mode: "counted", owned: 3 }, token))).item;
  const cues = (await json<{ item: ItemView }>(t.send("POST", "/api/admin/items", { name: "Pool cues", mode: "tagged", tags: ["Cue 1", "Cue 2"] }, token))).item;
  const state = () => json<DeskState>(t!.get("/api/desk/state", token));
  return { t, token, chargers, cues, state };
}

test("the desk is staff only: a guest gets nothing, the desk screen and signed-in staff get in", async () => {
  const { t, token } = await setup();
  assert.equal((await t.get("/api/desk/state")).status, 401);
  assert.equal((await t.send("POST", "/api/desk/lend", { itemId: "x", name: "Ann" })).status, 401);
  assert.equal((await t.get("/api/admin/log")).status, 401);
  assert.deepEqual(await json(t.get("/api/desk/me")), { access: null });
  assert.deepEqual(await json(t.get("/api/desk/me", token)), { access: "staff" });
  // Off a box the gateway's headers mean nothing: nobody can fake a desk screen.
  assert.equal((await t.get("/api/desk/state", undefined, DESK_SCREEN)).status, 401);
});

test("lend counted and tagged things, return them, and refuse what isn't there", async () => {
  const { t, token, chargers, cues, state } = await setup();
  const lend = (b: Record<string, unknown>) => t.send("POST", "/api/desk/lend", b, token);

  let r = await lend({ itemId: chargers.id, qty: 2, name: "Ann", note: "kept her ID" });
  assert.equal(r.status, 200);
  r = await lend({ itemId: chargers.id, qty: 2, name: "Bo" });
  assert.equal(r.status, 409);
  assert.match((await json<{ error: string }>(r)).error, /Only 1/);

  const cue1 = cues.tags[0];
  assert.equal((await lend({ itemId: cues.id, tagId: cue1.id, name: "Bo" })).status, 200);
  assert.equal((await lend({ itemId: cues.id, tagId: cue1.id, name: "Cy" })).status, 409, "the same cue can't go out twice");
  assert.equal((await lend({ itemId: cues.id, name: "Cy" })).status, 404, "a tagged item needs a tag");
  assert.equal((await lend({ itemId: chargers.id, name: "  " })).status, 400);

  let s = await state();
  const ch = s.items.find((i) => i.id === chargers.id)!;
  assert.deepEqual([ch.owned, ch.out, ch.free], [3, 2, 1]);
  const cu = s.items.find((i) => i.id === cues.id)!;
  assert.deepEqual([cu.owned, cu.out, cu.free], [2, 1, 1]);
  assert.equal(s.out.length, 2);
  assert.equal(s.out[0].who.name, "Bo");
  assert.equal(s.out[0].tagLabel, "Cue 1");
  assert.equal(s.out[1].note, "kept her ID");
  assert.equal(s.lookup, false, "no box: typed names only");

  // Someone called Ann already has two.
  assert.deepEqual(await json(t.send("POST", "/api/desk/name-check", { name: "ann" }, token)), { out: 2, unreturned: 0 });

  r = await t.send("POST", `/api/desk/loans/${s.out[1].id}/return`, {}, token);
  assert.equal(r.status, 200);
  assert.equal((await t.send("POST", `/api/desk/loans/${s.out[1].id}/return`, {}, token)).status, 404, "returned twice");
  s = await state();
  assert.equal(s.items.find((i) => i.id === chargers.id)!.free, 3);
});

test("the night ends at 4 AM: what's still out never came back, until staff close it", async () => {
  const { t, token, chargers, cues, state } = await setup();
  await t.send("POST", "/api/desk/lend", { itemId: chargers.id, name: "Ann" }, token);
  await t.send("POST", "/api/desk/lend", { itemId: cues.id, tagId: cues.tags[1].id, name: "Bo" }, token);

  // 8 PM → 5 AM the next morning.
  t.clock.now += 9 * HOUR;
  let s = await state();
  assert.equal(s.out.length, 0);
  assert.equal(s.unreturned.length, 2);
  assert.equal(s.items.find((i) => i.id === chargers.id)!.free, 2, "still not on the shelf");

  // Ann brought hers back late; Bo's cue is lost.
  const ann = s.unreturned.find((l) => l.who.name === "Ann")!;
  const bo = s.unreturned.find((l) => l.who.name === "Bo")!;
  assert.equal((await t.send("POST", `/api/desk/loans/${ann.id}/return`, {}, token)).status, 200);
  assert.equal((await t.send("POST", `/api/desk/loans/${bo.id}/lost`, {}, token)).status, 200);
  s = await state();
  assert.equal(s.unreturned.length, 0);
  const cu = s.items.find((i) => i.id === cues.id)!;
  assert.equal(cu.lost, 1);
  assert.equal(cu.tags.find((x) => x.label === "Cue 2")!.status, "lost");

  // A lost cue can't be lent until it's found.
  assert.equal((await t.send("POST", "/api/desk/lend", { itemId: cues.id, tagId: cues.tags[1].id, name: "Cy" }, token)).status, 409);
  assert.equal((await t.send("POST", `/api/admin/items/${cues.id}/tags/${cues.tags[1].id}`, { status: "ok" }, token)).status, 200);
  assert.equal((await t.send("POST", "/api/desk/lend", { itemId: cues.id, tagId: cues.tags[1].id, name: "Cy" }, token)).status, 200);

  // Tonight's loans can't be written off as lost yet.
  s = await state();
  assert.equal((await t.send("POST", `/api/desk/loans/${s.out[0].id}/lost`, {}, token)).status, 409);
});

test("the inventory side: lost on the shelf, found, written off, fewer owned", async () => {
  const { t, token, chargers, state } = await setup();
  assert.equal((await t.send("POST", `/api/admin/items/${chargers.id}/lost`, { delta: 1 }, token)).status, 200);
  let ch = (await state()).items.find((i) => i.id === chargers.id)!;
  assert.deepEqual([ch.owned, ch.lost, ch.free], [3, 1, 2]);
  assert.equal((await t.send("POST", `/api/admin/items/${chargers.id}/lost`, { delta: -2 }, token)).status, 409);
  assert.equal((await t.send("POST", `/api/admin/items/${chargers.id}/write-off`, {}, token)).status, 200);
  ch = (await state()).items.find((i) => i.id === chargers.id)!;
  assert.deepEqual([ch.owned, ch.lost, ch.free], [2, 0, 2]);

  await t.send("POST", "/api/desk/lend", { itemId: chargers.id, qty: 2, name: "Ann" }, token);
  assert.equal((await t.send("PATCH", `/api/admin/items/${chargers.id}`, { owned: 1 }, token)).status, 409, "can't own fewer than are out");
  assert.equal((await t.send("DELETE", `/api/admin/items/${chargers.id}`, undefined, token)).status, 409, "can't remove while out");
  assert.equal((await t.send("PATCH", `/api/admin/items/${chargers.id}`, { owned: 6, name: "Chargers" }, token)).status, 200);
  assert.equal((await t.send("POST", "/api/admin/items", { name: "chargers", mode: "counted", owned: 1 }, token)).status, 409, "names are unique, any case");
});

test("tagged items: add, rename and retire tags", async () => {
  const { t, token, cues, state } = await setup();
  let r = await json<{ item: ItemView }>(t.send("PATCH", `/api/admin/items/${cues.id}`, { addTags: ["Cue 3"] }, token));
  assert.equal(r.item.owned, 3);
  assert.equal((await t.send("PATCH", `/api/admin/items/${cues.id}`, { addTags: ["cue 3"] }, token)).status, 409);
  r = await json<{ item: ItemView }>(t.send("PATCH", `/api/admin/items/${cues.id}`, { renameTag: { id: cues.tags[0].id, label: "Short cue" } }, token));
  assert.equal(r.item.tags[0].label, "Short cue");
  r = await json<{ item: ItemView }>(t.send("POST", `/api/admin/items/${cues.id}/tags/${cues.tags[0].id}`, { status: "retired" }, token));
  assert.equal(r.item.owned, 2);
  assert.equal((await state()).items.find((i) => i.id === cues.id)!.free, 2);
});

test("the log: every change, searchable, kept 90 days, names but never numbers", async () => {
  const { t: first, token, chargers } = await setup();
  await first.send("POST", "/api/desk/lend", { itemId: chargers.id, name: "Ann Smith" }, token);
  let page = await json<LogPage>(first.get("/api/admin/log?q=ann", token));
  assert.equal(page.total, 1);
  assert.equal(page.entries[0].kind, "out");
  assert.equal(page.entries[0].who, "Ann Smith");
  assert.equal(page.entries[0].member, false);
  assert.equal((await json<LogPage>(first.get("/api/admin/log?q=nobody", token))).total, 0);

  // 91 days later the old entries go when the app starts.
  const dir = first.dataDir;
  await first.stop(true);
  t = await startApp({ dataDir: dir, now: Date.now() + 91 * DAY });
  const token2 = await t.login();
  page = await json<LogPage>(t.get("/api/admin/log", token2));
  // The lending entry is gone; what's left is today's note that the charger never came back.
  assert.deepEqual(page.entries.map((e) => e.kind), ["unreturned"]);
});

test("everything survives a restart", async () => {
  const { t: first, token, chargers } = await setup();
  await first.send("POST", "/api/desk/lend", { itemId: chargers.id, name: "Ann" }, token);
  await first.send("POST", "/api/desk/closing", { on: true }, token);
  await new Promise((r) => setTimeout(r, 50));
  const dir = first.dataDir;
  const now = first.clock.now;
  await first.stop(true);
  t = await startApp({ dataDir: dir, now });
  const s = await json<DeskState>(t.get("/api/desk/state", await t.login()));
  assert.equal(s.out.length, 1);
  assert.equal(s.closing.active, true);
  assert.equal(s.closing.reason, "staff");
  const items = JSON.parse(await readFile(path.join(dir, "items.json"), "utf8")) as unknown[];
  assert.equal(items.length, 2);
});

test("closing time standalone: the staff's button and the app's own time", async () => {
  const { t, token, chargers } = await setup();
  let s = await json<DeskState>(t.get("/api/desk/state", token));
  assert.equal(s.closing.source, "none");
  assert.equal(s.closing.active, false);

  s = (await json<{ state: DeskState }>(t.send("POST", "/api/desk/closing", { on: true }, token))).state;
  assert.equal(s.closing.active, true);
  s = (await json<{ state: DeskState }>(t.send("POST", "/api/desk/closing", { on: false }, token))).state;
  assert.equal(s.closing.active, false);

  // 02:00 close, 30 minutes' warning; it's 8 PM.
  assert.equal((await t.send("PUT", "/api/admin/settings", { name: "", closeTime: "02:00", leadMinutes: 30, country: "" }, token)).status, 200);
  await t.send("POST", "/api/desk/lend", { itemId: chargers.id, name: "Ann" }, token);
  s = await json<DeskState>(t.get("/api/desk/state", token));
  assert.equal(s.closing.source, "time");
  assert.equal(s.closing.active, false);
  t.clock.now += 5 * HOUR + 31 * 60_000; // 1:31 AM
  s = await json<DeskState>(t.get("/api/desk/state", token));
  assert.equal(s.closing.active, true);
  assert.equal(s.out.length, 1);
});
