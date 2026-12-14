// The house items and who has them: the rules, in memory, saved to items.json and loans.json
// after every change. Every change is synchronous in memory (Express runs one handler at a
// time between awaits), so two staff tapping at once can't lend the same cue twice.
//
// Counted item:  free = owned - lost - out.   Tagged item: a tag is free when it's "ok" and on
// no loan. A loan that is still out when the venue's day ends (4 AM) becomes "unreturned" and
// stays until staff say it came back or is lost.

import { randomBytes } from "node:crypto";
import { log, type JsonStore } from "@bargames/gamekit/server";
import {
  BORROWER_MAX,
  cleanText,
  MAX_ITEMS,
  MAX_TAGS,
  NOTE_MAX,
  type Borrower,
  type BorrowerView,
  type Item,
  type ItemInput,
  type ItemPatch,
  type ItemView,
  type Loan,
  type LoanView,
  type LogEntry,
  type LogKind,
  type TagStatus,
} from "@houseitems/shared";
import type { LogBook } from "./logBook.js";

const ITEMS_FILE = "items.json";
const LOANS_FILE = "loans.json";

/** A refusal staff see as-is, with the HTTP status to send. */
export class LedgerError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const newId = () => randomBytes(8).toString("hex");

const isItem = (v: unknown): v is Item => {
  const i = v as Item;
  return !!i && typeof i.id === "string" && typeof i.name === "string" && (i.mode === "counted" || i.mode === "tagged") && Array.isArray(i.tags);
};
const isLoan = (v: unknown): v is Loan => {
  const l = v as Loan;
  return !!l && typeof l.id === "string" && typeof l.itemId === "string" && !!l.who && (l.state === "out" || l.state === "unreturned");
};
const arrayOf =
  <T>(is: (v: unknown) => v is T) =>
  (v: unknown): v is T[] =>
    Array.isArray(v) && v.every(is);

export const borrowerName = (b: Borrower): string => (b.kind === "member" ? b.displayName : b.name);

export function borrowerView(b: Borrower): BorrowerView {
  return b.kind === "member" ? { name: b.displayName, member: true, ...(b.maskedPhone ? { maskedPhone: b.maskedPhone } : {}) } : { name: b.name, member: false };
}

export interface Holdings {
  out: number;
  unreturned: number;
}

export interface LendInput {
  itemId: string;
  tagId?: string;
  qty?: number;
  who: Borrower;
  note?: string;
}

export class Ledger {
  private items: Item[] = [];
  private loans: Loan[] = [];
  private saving: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly json: JsonStore,
    private readonly book: LogBook,
    private readonly now: () => number,
  ) {}

  async init(): Promise<void> {
    // An unreadable file is kept untouched by the kit's store and read as missing; refuse to
    // start over it, so a damaged file never gets overwritten with an empty list.
    for (const [file, set, is] of [
      [ITEMS_FILE, (v: Item[]) => (this.items = v), arrayOf(isItem)],
      [LOANS_FILE, (v: Loan[]) => (this.loans = v), arrayOf(isLoan)],
    ] as const) {
      const r = await this.json.readResult(file, is as (v: unknown) => v is never);
      if (r.kind === "invalid") throw new Error(`${file} in the data folder is damaged (${r.error}). Fix or move it, then start again.`);
      if (r.kind === "ok") (set as (v: unknown) => void)(r.value);
    }
  }

  // ---------------------------------------------------------------- reading

  private item(id: string): Item {
    const it = this.items.find((i) => i.id === id);
    if (!it) throw new LedgerError(404, "That item isn't on the list any more.");
    return it;
  }

  private loansOf(itemId: string): Loan[] {
    return this.loans.filter((l) => l.itemId === itemId);
  }

  itemView(it: Item): ItemView {
    const loans = this.loansOf(it.id);
    const out = loans.reduce((n, l) => n + l.qty, 0);
    if (it.mode === "counted") {
      return { id: it.id, name: it.name, mode: it.mode, owned: it.owned, out, lost: it.lost, free: Math.max(0, it.owned - it.lost - out), tags: [] };
    }
    const onLoan = new Set(loans.map((l) => l.tagId));
    const tags = it.tags.map((t) => ({ id: t.id, label: t.label, status: t.status, out: onLoan.has(t.id) }));
    return {
      id: it.id,
      name: it.name,
      mode: it.mode,
      owned: it.tags.filter((t) => t.status !== "retired").length,
      out,
      lost: it.tags.filter((t) => t.status === "lost").length,
      free: tags.filter((t) => t.status === "ok" && !t.out).length,
      tags,
    };
  }

  itemViews(): ItemView[] {
    return this.items.map((i) => this.itemView(i));
  }

  loanView(l: Loan): LoanView {
    const it = this.items.find((i) => i.id === l.itemId);
    const tag = l.tagId ? it?.tags.find((t) => t.id === l.tagId) : undefined;
    return {
      id: l.id,
      itemId: l.itemId,
      itemName: it?.name ?? "(removed item)",
      ...(tag ? { tagLabel: tag.label } : {}),
      qty: l.qty,
      who: borrowerView(l.who),
      ...(l.note ? { note: l.note } : {}),
      outAt: new Date(l.outAt).toISOString(),
      state: l.state,
    };
  }

  /** Loans in a state, newest first. */
  loanViews(state: Loan["state"]): LoanView[] {
    // Newest first; loans made in the same millisecond keep the order they were made in.
    return this.loans
      .filter((l) => l.state === state)
      .reverse()
      .sort((a, b) => b.outAt - a.outAt)
      .map((l) => this.loanView(l));
  }

  /** How many things are out in a state (a loan of 3 chargers counts 3). */
  count(state: Loan["state"]): number {
    return this.loans.reduce((n, l) => n + (l.state === state ? l.qty : 0), 0);
  }

  outLoans(): readonly Loan[] {
    return this.loans.filter((l) => l.state === "out");
  }

  /** What one borrower has: a member by id, or a typed name (any case). */
  holdings(match: { memberId: string } | { name: string }): Holdings {
    const want = "name" in match ? match.name.trim().toLowerCase() : "";
    const mine = this.loans.filter((l) =>
      "memberId" in match ? l.who.kind === "member" && l.who.memberId === match.memberId : l.who.kind === "name" && l.who.name.toLowerCase() === want,
    );
    return {
      out: mine.reduce((n, l) => n + (l.state === "out" ? l.qty : 0), 0),
      unreturned: mine.reduce((n, l) => n + (l.state === "unreturned" ? l.qty : 0), 0),
    };
  }

  // ---------------------------------------------------------------- lending

  lend(i: LendInput, by: string): Loan {
    const it = this.item(i.itemId);
    const note = cleanText(i.note ?? "", NOTE_MAX);
    const who: Borrower = i.who.kind === "name" ? { kind: "name", name: cleanText(i.who.name, BORROWER_MAX) } : i.who;
    if (who.kind === "name" && !who.name) throw new LedgerError(400, "Type the guest's name.");
    let qty = 1;
    let tagId: string | undefined;
    if (it.mode === "counted") {
      qty = i.qty ?? 1;
      if (!Number.isInteger(qty) || qty < 1) throw new LedgerError(400, "Lend at least one.");
      const free = this.itemView(it).free;
      if (qty > free) throw new LedgerError(409, free === 0 ? `No ${it.name} left to lend.` : `Only ${free} ${it.name} left to lend.`);
    } else {
      const tag = it.tags.find((t) => t.id === i.tagId);
      if (!tag || tag.status === "retired") throw new LedgerError(404, "Pick which one you're lending.");
      if (tag.status === "lost") throw new LedgerError(409, `${tag.label} is marked lost. Mark it found first.`);
      if (this.loans.some((l) => l.tagId === tag.id)) throw new LedgerError(409, `${tag.label} is already out.`);
      tagId = tag.id;
    }
    const loan: Loan = { id: newId(), itemId: it.id, ...(tagId ? { tagId } : {}), qty, who, ...(note ? { note } : {}), outAt: this.now(), state: "out" };
    this.loans.push(loan);
    this.write(loan, "out", by);
    this.save();
    return loan;
  }

  /** It came back (tonight's, or one that never came back on an earlier night). */
  returnLoan(id: string, by: string): Loan {
    const loan = this.takeLoan(id);
    this.write(loan, "returned", by);
    this.save();
    return loan;
  }

  /** A loan that never came back is written off: the thing counts as lost. */
  loseLoan(id: string, by: string): Loan {
    const loan = this.loans.find((l) => l.id === id);
    if (!loan) throw new LedgerError(404, "That loan is already closed.");
    if (loan.state !== "unreturned") throw new LedgerError(409, "It's still out tonight. Mark it lost once the night is over.");
    this.takeLoan(id);
    const it = this.items.find((i) => i.id === loan.itemId);
    if (it?.mode === "counted") it.lost += loan.qty;
    else if (it) {
      const tag = it.tags.find((t) => t.id === loan.tagId);
      if (tag) tag.status = "lost";
    }
    this.write(loan, "lost", by);
    this.save();
    return loan;
  }

  private takeLoan(id: string): Loan {
    const at = this.loans.findIndex((l) => l.id === id);
    if (at < 0) throw new LedgerError(404, "That loan is already closed.");
    return this.loans.splice(at, 1)[0];
  }

  /** Loans lent before the day started that are still out become "unreturned". */
  rollover(dayStart: number, by = "closing"): Loan[] {
    const moved = this.loans.filter((l) => l.state === "out" && l.outAt < dayStart);
    for (const l of moved) {
      l.state = "unreturned";
      this.write(l, "unreturned", by);
    }
    if (moved.length) this.save();
    return moved;
  }

  // ---------------------------------------------------------------- the list

  createItem(input: ItemInput): Item {
    if (this.items.length >= MAX_ITEMS) throw new LedgerError(409, `At most ${MAX_ITEMS} items.`);
    if (this.items.some((i) => i.name.toLowerCase() === input.name.toLowerCase())) throw new LedgerError(409, `There's already an item called ${input.name}.`);
    const it: Item = {
      id: newId(),
      name: input.name,
      mode: input.mode,
      owned: input.mode === "counted" ? (input.owned ?? 0) : 0,
      lost: 0,
      tags: input.mode === "tagged" ? (input.tags ?? []).map((label) => ({ id: newId(), label, status: "ok" as TagStatus })) : [],
      createdAt: this.now(),
    };
    this.items.push(it);
    this.save();
    return it;
  }

  patchItem(id: string, p: ItemPatch): Item {
    const it = this.item(id);
    if (p.name && p.name.toLowerCase() !== it.name.toLowerCase() && this.items.some((i) => i.name.toLowerCase() === p.name!.toLowerCase()))
      throw new LedgerError(409, `There's already an item called ${p.name}.`);
    if (p.owned !== undefined) {
      if (it.mode !== "counted") throw new LedgerError(400, "Add or retire tags instead.");
      const v = this.itemView(it);
      if (p.owned < it.lost + v.out) throw new LedgerError(409, `${v.out} out and ${it.lost} lost: the venue can't have fewer than ${it.lost + v.out}.`);
    }
    const labels = new Set(it.tags.map((t) => t.label.toLowerCase()));
    if (p.addTags?.length) {
      if (it.mode !== "tagged") throw new LedgerError(400, "This item is counted, not tagged.");
      for (const l of p.addTags) if (labels.has(l.toLowerCase())) throw new LedgerError(409, `There's already a ${l}.`);
      if (it.tags.length + p.addTags.length > MAX_TAGS) throw new LedgerError(409, `At most ${MAX_TAGS} tags on one item.`);
    }
    if (p.renameTag) {
      const tag = it.tags.find((t) => t.id === p.renameTag!.id);
      if (!tag) throw new LedgerError(404, "That tag isn't there any more.");
      if (tag.label.toLowerCase() !== p.renameTag.label.toLowerCase() && labels.has(p.renameTag.label.toLowerCase())) throw new LedgerError(409, `There's already a ${p.renameTag.label}.`);
    }
    // Checked everything: now change it.
    if (p.name) it.name = p.name;
    if (p.owned !== undefined) it.owned = p.owned;
    for (const label of p.addTags ?? []) it.tags.push({ id: newId(), label, status: "ok" });
    if (p.renameTag) it.tags.find((t) => t.id === p.renameTag!.id)!.label = p.renameTag.label;
    this.save();
    return it;
  }

  /** Off the list for good. Refused while any of it is out: those loans need closing first. */
  deleteItem(id: string): void {
    const it = this.item(id);
    if (this.loansOf(id).length) throw new LedgerError(409, `Some ${it.name} are still out. Close those first.`);
    this.items = this.items.filter((i) => i.id !== id);
    this.save();
  }

  /** A tagged thing on the shelf: lost, found again, or retired (never lent again). */
  setTag(itemId: string, tagId: string, status: TagStatus, by: string): Item {
    const it = this.item(itemId);
    const tag = it.tags.find((t) => t.id === tagId);
    if (!tag) throw new LedgerError(404, "That tag isn't there any more.");
    if (this.loans.some((l) => l.tagId === tagId)) throw new LedgerError(409, `${tag.label} is out. Close the loan first.`);
    if (tag.status === status) return it;
    const kind: LogKind = status === "lost" ? "lost" : status === "retired" ? "retired" : "found";
    tag.status = status;
    this.book.add({ at: this.now(), kind, itemId: it.id, itemName: it.name, tagLabel: tag.label, qty: 1, by });
    this.save();
    return it;
  }

  /** Counted things: `delta` more lost (positive) or found again (negative). */
  shelfLost(itemId: string, delta: number, by: string): Item {
    const it = this.item(itemId);
    if (it.mode !== "counted") throw new LedgerError(400, "Mark the tag lost or found instead.");
    if (!Number.isInteger(delta) || delta === 0) throw new LedgerError(400, "How many?");
    if (delta > 0 && delta > this.itemView(it).free) throw new LedgerError(409, `Only ${this.itemView(it).free} on the shelf.`);
    if (delta < 0 && -delta > it.lost) throw new LedgerError(409, `Only ${it.lost} marked lost.`);
    it.lost += delta;
    this.book.add({ at: this.now(), kind: delta > 0 ? "lost" : "found", itemId: it.id, itemName: it.name, qty: Math.abs(delta), by });
    this.save();
    return it;
  }

  /** Lost ones are gone for good: they stop counting as owned. */
  writeOffLost(itemId: string, by: string): Item {
    const it = this.item(itemId);
    if (it.mode === "counted") {
      if (!it.lost) return it;
      this.book.add({ at: this.now(), kind: "retired", itemId: it.id, itemName: it.name, qty: it.lost, by });
      it.owned -= it.lost;
      it.lost = 0;
    } else {
      for (const t of it.tags.filter((x) => x.status === "lost")) {
        t.status = "retired";
        this.book.add({ at: this.now(), kind: "retired", itemId: it.id, itemName: it.name, tagLabel: t.label, qty: 1, by });
      }
    }
    this.save();
    return it;
  }

  // ---------------------------------------------------------------- saving

  private write(l: Loan, kind: LogKind, by: string): void {
    const it = this.items.find((i) => i.id === l.itemId);
    const tag = l.tagId ? it?.tags.find((t) => t.id === l.tagId) : undefined;
    const e: LogEntry = {
      at: this.now(),
      kind,
      itemId: l.itemId,
      itemName: it?.name ?? "(removed item)",
      ...(tag ? { tagLabel: tag.label } : {}),
      qty: l.qty,
      who: borrowerName(l.who),
      ...(l.who.kind === "member" ? { memberId: l.who.memberId } : {}),
      ...(l.note ? { note: l.note } : {}),
      by,
    };
    this.book.add(e);
  }

  private save(): void {
    const items = structuredClone(this.items);
    const loans = structuredClone(this.loans);
    this.saving = this.saving
      .then(() => Promise.all([this.json.write(ITEMS_FILE, items), this.json.write(LOANS_FILE, loans)]))
      .catch((err: unknown) => log.error("ledger", "could not save", { err: String(err) }));
  }

  flush(): Promise<unknown> {
    return Promise.all([this.saving, this.book.flush()]);
  }
}
