// The log of sign-outs, returns and shelf changes: one JSON line per entry in log.jsonl,
// kept LOG_DAYS (90) days. Names only, never a number. Small enough to read whole when staff
// search it (a busy bar lends a few hundred things a week).

import { appendFile, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { log } from "@bargames/gamekit/server";
import type { LogEntry } from "@houseitems/shared";

const FILE = "log.jsonl";

const isEntry = (v: unknown): v is LogEntry =>
  !!v && typeof v === "object" && typeof (v as LogEntry).at === "number" && typeof (v as LogEntry).kind === "string" && typeof (v as LogEntry).itemName === "string";

export class LogBook {
  private entries: LogEntry[] = [];
  /** Writes in order, one at a time. */
  private chain: Promise<unknown> = Promise.resolve();
  private readonly file: string;

  constructor(dir: string) {
    this.file = path.join(dir, FILE);
  }

  async init(): Promise<void> {
    let text = "";
    try {
      text = await readFile(this.file, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
    let bad = 0;
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        const v = JSON.parse(line) as unknown;
        if (isEntry(v)) this.entries.push(v);
        else bad++;
      } catch {
        bad++;
      }
    }
    if (bad) log.warn("log", "skipped unreadable log lines", { lines: bad });
  }

  add(e: LogEntry): void {
    this.entries.push(e);
    const line = JSON.stringify(e) + "\n";
    this.chain = this.chain.then(() => appendFile(this.file, line, "utf8")).catch((err: unknown) => log.error("log", "could not write the log", { err: String(err) }));
  }

  /** Newest first. `q` matches the item, the tag or the borrower's name, any case. */
  search(q: string, limit: number): { entries: LogEntry[]; total: number } {
    const needle = q.trim().toLowerCase();
    const hit = (e: LogEntry) => !needle || [e.itemName, e.tagLabel ?? "", e.who ?? "", e.note ?? ""].some((s) => s.toLowerCase().includes(needle));
    const found: LogEntry[] = [];
    let total = 0;
    for (let i = this.entries.length - 1; i >= 0; i--) {
      if (!hit(this.entries[i])) continue;
      total++;
      if (found.length < limit) found.push(this.entries[i]);
    }
    return { entries: found, total };
  }

  /** Drops entries older than `before`; returns how many. Rewrites the file atomically. */
  async prune(before: number): Promise<number> {
    const keep = this.entries.filter((e) => e.at >= before);
    const gone = this.entries.length - keep.length;
    if (!gone) return 0;
    this.entries = keep;
    const run = async () => {
      const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
      await writeFile(tmp, this.entries.map((e) => JSON.stringify(e) + "\n").join(""), "utf8");
      await rename(tmp, this.file);
    };
    this.chain = this.chain.then(run).catch((err: unknown) => log.error("log", "could not rewrite the log", { err: String(err) }));
    await this.chain;
    return gone;
  }

  /** Waits for pending writes (tests, shutdown). */
  flush(): Promise<unknown> {
    return this.chain;
  }

  get size(): number {
    return this.entries.length;
  }
}
