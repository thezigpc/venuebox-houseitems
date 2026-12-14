// The app's own settings and the limits on what staff type. One place, used by the server to
// check what it's sent and by the pages to show the same limits.

import { isCountry } from "./phone.js";
import type { ItemInput, ItemMode, ItemPatch } from "./types.js";

export const DEFAULT_NAME = "House Items";

/** The log keeps sign-outs and returns this long (the owner's choice, 2026-12-14). */
export const LOG_DAYS = 90;

export const MAX_ITEMS = 100;
export const MAX_TAGS = 200;
export const MAX_OWNED = 9999;
export const NAME_MAX = 40;
export const TAG_MAX = 24;
export const BORROWER_MAX = 40;
export const NOTE_MAX = 80;
export const LEAD_MAX = 180;

export interface Settings {
  /** The name standalone (on a box the venue's name for the app wins). Empty: the default. */
  name: string;
  /**
   * When the venue closes, "HH:MM" (24-hour, venue time), used only when the box has no
   * business hours. Empty: no fallback, staff press "We're closing".
   */
  closeTime: string;
  /** Minutes before closing the alert starts (the "last call" warning). */
  leadMinutes: number;
  /** Country phone numbers are read in. Empty: the venue's (box), else the US. */
  country: string;
}

export const DEFAULT_SETTINGS: Settings = { name: "", closeTime: "", leadMinutes: 30, country: "" };

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export type Clean<T> = { ok: true; value: T } | { ok: false; error: string };

/** Text staff typed: one line, no control characters, trimmed, at most `max` characters. */
export function cleanText(v: unknown, max: number): string {
  if (typeof v !== "string") return "";
  return v
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .trim();
}

/** Stored settings, with anything missing or wrong replaced by the default. */
export function settingsFromStored(v: unknown): Settings {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const r = cleanSettings({ ...DEFAULT_SETTINGS, ...o });
  if (r.ok) return r.value;
  // Field by field: keep what's good.
  const out = { ...DEFAULT_SETTINGS };
  for (const k of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
    const one = cleanSettings({ ...DEFAULT_SETTINGS, [k]: o[k] });
    if (one.ok) (out as Record<string, unknown>)[k] = one.value[k];
  }
  return out;
}

export function cleanSettings(v: unknown): Clean<Settings> {
  if (!v || typeof v !== "object") return { ok: false, error: "No settings sent." };
  const o = v as Record<string, unknown>;
  const name = cleanText(o.name ?? "", NAME_MAX);
  const closeTime = typeof o.closeTime === "string" ? o.closeTime.trim() : "";
  if (closeTime && !HHMM.test(closeTime)) return { ok: false, error: "Closing time must look like 02:00." };
  const lead = Number(o.leadMinutes);
  if (!Number.isInteger(lead) || lead < 0 || lead > LEAD_MAX) return { ok: false, error: `Warn between 0 and ${LEAD_MAX} minutes before closing.` };
  const country = typeof o.country === "string" ? o.country.trim().toUpperCase() : "";
  if (country && !isCountry(country)) return { ok: false, error: "That isn't a country we know." };
  return { ok: true, value: { name, closeTime, leadMinutes: lead, country } };
}

const isMode = (m: unknown): m is ItemMode => m === "counted" || m === "tagged";

function cleanTagList(v: unknown): Clean<string[]> {
  if (v === undefined) return { ok: true, value: [] };
  if (!Array.isArray(v)) return { ok: false, error: "Tags must be a list." };
  const out: string[] = [];
  for (const t of v) {
    const label = cleanText(t, TAG_MAX);
    if (!label) continue;
    if (out.some((x) => x.toLowerCase() === label.toLowerCase())) return { ok: false, error: `"${label}" is in the list twice.` };
    out.push(label);
  }
  if (out.length > MAX_TAGS) return { ok: false, error: `At most ${MAX_TAGS} tags on one item.` };
  return { ok: true, value: out };
}

export function cleanItemInput(v: unknown): Clean<ItemInput> {
  if (!v || typeof v !== "object") return { ok: false, error: "No item sent." };
  const o = v as Record<string, unknown>;
  const name = cleanText(o.name, NAME_MAX);
  if (!name) return { ok: false, error: "Give the item a name." };
  if (!isMode(o.mode)) return { ok: false, error: "Choose counted or one by one." };
  if (o.mode === "counted") {
    const owned = Number(o.owned ?? 0);
    if (!Number.isInteger(owned) || owned < 0 || owned > MAX_OWNED) return { ok: false, error: `How many: 0 to ${MAX_OWNED}.` };
    return { ok: true, value: { name, mode: "counted", owned } };
  }
  const tags = cleanTagList(o.tags);
  if (!tags.ok) return tags;
  return { ok: true, value: { name, mode: "tagged", tags: tags.value } };
}

export function cleanItemPatch(v: unknown): Clean<ItemPatch> {
  if (!v || typeof v !== "object") return { ok: false, error: "Nothing to change." };
  const o = v as Record<string, unknown>;
  const out: ItemPatch = {};
  if (o.name !== undefined) {
    const name = cleanText(o.name, NAME_MAX);
    if (!name) return { ok: false, error: "Give the item a name." };
    out.name = name;
  }
  if (o.owned !== undefined) {
    const owned = Number(o.owned);
    if (!Number.isInteger(owned) || owned < 0 || owned > MAX_OWNED) return { ok: false, error: `How many: 0 to ${MAX_OWNED}.` };
    out.owned = owned;
  }
  if (o.addTags !== undefined) {
    const tags = cleanTagList(o.addTags);
    if (!tags.ok) return tags;
    out.addTags = tags.value;
  }
  if (o.renameTag !== undefined) {
    const r = o.renameTag as Record<string, unknown> | null;
    const label = cleanText(r?.label, TAG_MAX);
    if (!r || typeof r.id !== "string" || !label) return { ok: false, error: "Give the tag a name." };
    out.renameTag = { id: r.id, label };
  }
  return { ok: true, value: out };
}

/** Labels for n new tags: "Cue 1", "Cue 2"… continuing after the ones the item has. */
export function numberedTags(base: string, n: number, existing: readonly string[] = []): string[] {
  const taken = new Set(existing.map((s) => s.toLowerCase()));
  const out: string[] = [];
  const stem = cleanText(base, TAG_MAX - 4) || "#";
  for (let i = 1; out.length < n && i < 10_000; i++) {
    const label = stem === "#" ? `#${i}` : `${stem} ${i}`;
    if (!taken.has(label.toLowerCase())) out.push(label);
  }
  return out;
}
