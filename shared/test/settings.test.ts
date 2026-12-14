import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanItemInput, cleanItemPatch, cleanSettings, cleanText, DEFAULT_SETTINGS, numberedTags, parsePhone, settingsFromStored } from "../src/index.js";

test("cleanText: one line, trimmed, capped", () => {
  assert.equal(cleanText("  Pool\ncue\t  ball  ", 40), "Pool cue ball");
  assert.equal(cleanText("x".repeat(50), 10), "x".repeat(10));
  assert.equal(cleanText(42, 10), "");
});

test("settings: defaults, a bad field keeps the rest", () => {
  assert.deepEqual(settingsFromStored(null), DEFAULT_SETTINGS);
  const s = settingsFromStored({ closeTime: "25:00", leadMinutes: 15, country: "CA" });
  assert.equal(s.closeTime, "");
  assert.equal(s.leadMinutes, 15);
  assert.equal(s.country, "CA");
  assert.equal(cleanSettings({ ...DEFAULT_SETTINGS, closeTime: "2am" }).ok, false);
  assert.equal(cleanSettings({ ...DEFAULT_SETTINGS, leadMinutes: 999 }).ok, false);
  assert.equal(cleanSettings({ ...DEFAULT_SETTINGS, country: "ZZ" }).ok, false);
  const ok = cleanSettings({ ...DEFAULT_SETTINGS, closeTime: "02:00", country: "us" });
  assert.ok(ok.ok && ok.value.closeTime === "02:00" && ok.value.country === "US");
});

test("items: counted or tagged, per item", () => {
  const c = cleanItemInput({ name: " Phone chargers ", mode: "counted", owned: 5 });
  assert.ok(c.ok);
  assert.deepEqual(c.value, { name: "Phone chargers", mode: "counted", owned: 5 });
  const t = cleanItemInput({ name: "Pool cues", mode: "tagged", tags: ["Cue 1", " Cue 2 ", ""] });
  assert.ok(t.ok && t.value.mode === "tagged");
  assert.deepEqual(t.value.tags, ["Cue 1", "Cue 2"]);
  assert.equal(cleanItemInput({ name: "Cues", mode: "tagged", tags: ["A", "a"] }).ok, false);
  assert.equal(cleanItemInput({ name: "", mode: "counted" }).ok, false);
  assert.equal(cleanItemInput({ name: "X", mode: "lots" }).ok, false);
  assert.equal(cleanItemInput({ name: "X", mode: "counted", owned: -1 }).ok, false);
  assert.equal(cleanItemPatch({ owned: 1.5 }).ok, false);
  assert.equal(cleanItemPatch({ renameTag: { id: "x", label: "" } }).ok, false);
});

test("numberedTags carries on after the tags an item has", () => {
  assert.deepEqual(numberedTags("Cue", 3), ["Cue 1", "Cue 2", "Cue 3"]);
  assert.deepEqual(numberedTags("Cue", 2, ["Cue 1", "cue 3"]), ["Cue 2", "Cue 4"]);
  assert.deepEqual(numberedTags("", 2), ["#1", "#2"]);
});

test("phone numbers are read in the venue's country", () => {
  assert.equal(parsePhone("828-555-0142", "US"), "+18285550142");
  assert.equal(parsePhone("12", "US"), null);
});
