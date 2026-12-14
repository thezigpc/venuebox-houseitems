// "/admin": the item list (counted or one by one, per item), what's lost and found, things that
// never came back, the 90-day log, and the settings (closing time). Staff only.

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { bgUrl } from "@bargames/sdk/client";
import {
  COUNTRIES,
  DEFAULT_SETTINGS,
  LEAD_MAX,
  LOG_DAYS,
  MAX_OWNED,
  NAME_MAX,
  numberedTags,
  TAG_MAX,
  type DeskState,
  type ItemMode,
  type ItemView,
  type LogKind,
  type LogPage,
  type Settings,
} from "@houseitems/shared";
import { api, ApiError } from "../api";
import { StaffGate, type Staff } from "../StaffGate";
import { useVenue } from "../useVenue";
import { useGameName } from "../useGameName";

export function AdminPage() {
  useVenue();
  return <StaffGate title="House Items">{(staff) => <Admin staff={staff} />}</StaffGate>;
}

type Run = (fn: () => Promise<unknown>, done?: string) => Promise<boolean>;

function Admin({ staff }: { staff: Staff }) {
  const name = useGameName();
  const [desk, setDesk] = useState<DeskState | null>(null);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);

  const fail = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError && err.status === 401) return staff.expired();
      setMessage({ text: err instanceof Error ? err.message : "That didn't work.", error: true });
    },
    [staff],
  );

  const load = useCallback(async () => {
    try {
      setDesk(await api.desk());
    } catch (err) {
      fail(err);
    }
  }, [fail]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!message || message.error) return;
    const t = setTimeout(() => setMessage(null), 3500);
    return () => clearTimeout(t);
  }, [message]);

  /** Runs a change, then reloads the list. */
  const run: Run = async (fn, done) => {
    try {
      await fn();
      if (done) setMessage({ text: done, error: false });
      else setMessage(null);
      await load();
      return true;
    } catch (err) {
      fail(err);
      return false;
    }
  };

  return (
    <div className="page admin">
      <header className="admin-head">
        <h1>{name}</h1>
        <nav>
          <a className="button primary" href={bgUrl("/desk")}>
            Lending desk
          </a>
          <button className="ghost" onClick={() => void staff.signOut()}>
            Sign out
          </button>
        </nav>
      </header>
      <nav className="jump">
        <a href="#items">Items</a>
        <a href="#unreturned">Never came back</a>
        <a href="#log">Log</a>
        <a href="#settings">Settings</a>
      </nav>
      {message && (
        <p className={message.error ? "error banner" : "ok banner"} role={message.error ? "alert" : "status"}>
          {message.text}
        </p>
      )}

      <section id="items" className="card">
        <h2>Items</h2>
        <p className="muted">
          What the venue lends. Count some ("5 chargers") and give others a label each ("Cue 3"), whichever suits the thing.
        </p>
        {!desk ? (
          <p className="muted">Loading…</p>
        ) : (
          <>
            {desk.items.length === 0 && <p className="muted">Nothing yet. Add the first item below.</p>}
            {desk.items.map((it) => (
              <ItemCard key={it.id} item={it} run={run} />
            ))}
          </>
        )}
        <AddItem run={run} />
      </section>

      <section id="unreturned" className="card">
        <h2>Never came back</h2>
        {!desk || desk.unreturned.length === 0 ? (
          <p className="muted">Nothing. Everything lent on earlier nights came back.</p>
        ) : (
          <ul className="loans">
            {desk.unreturned.map((l) => (
              <li key={l.id} className="loan">
                <div className="loan-what">
                  <strong>{l.tagLabel ? `${l.itemName}: ${l.tagLabel}` : l.qty > 1 ? `${l.qty} × ${l.itemName}` : l.itemName}</strong>
                  <span className="loan-who">
                    {l.who.name}
                    {l.who.member && <span className="badge">member</span>}
                    {l.who.maskedPhone && <span className="muted"> {l.who.maskedPhone}</span>}
                  </span>
                  <span className="muted small">
                    {new Date(l.outAt).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
                    {l.note ? ` · ${l.note}` : ""}
                  </span>
                </div>
                <div className="loan-actions">
                  <button className="ghost" onClick={() => void run(() => api.lost(l.id), "Marked lost.")}>
                    Lost
                  </button>
                  <button className="primary" onClick={() => void run(() => api.returned(l.id), "Marked back.")}>
                    It's back
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <LogSection onError={fail} />
      <SettingsSection onError={fail} onSaved={() => void load().then(() => setMessage({ text: "Settings saved.", error: false }))} />
    </div>
  );
}

function ItemCard({ item, run }: { item: ItemView; run: Run }) {
  const [name, setName] = useState(item.name);
  const [owned, setOwned] = useState(String(item.owned));
  const [newTag, setNewTag] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => {
    setName(item.name);
    setOwned(String(item.owned));
  }, [item.name, item.owned]);

  const save = (e: FormEvent) => {
    e.preventDefault();
    const patch: { name?: string; owned?: number } = {};
    if (name.trim() !== item.name) patch.name = name;
    if (item.mode === "counted" && Number(owned) !== item.owned) patch.owned = Number(owned);
    if (Object.keys(patch).length) void run(() => api.patchItem(item.id, patch), "Saved.");
  };
  const changed = name.trim() !== item.name || (item.mode === "counted" && owned !== String(item.owned));

  return (
    <div className="item-card">
      <form className="item-row" onSubmit={save}>
        <label className="grow">
          <span className="sr-only">Name</span>
          <input type="text" value={name} maxLength={NAME_MAX} onChange={(e) => setName(e.target.value)} />
        </label>
        {item.mode === "counted" && (
          <label className="owned">
            Have
            <input type="text" inputMode="numeric" value={owned} maxLength={4} onChange={(e) => setOwned(e.target.value.replace(/\D/g, ""))} />
          </label>
        )}
        {changed && <button className="primary">Save</button>}
      </form>
      <p className="item-sum muted">
        {item.mode === "counted" ? "Counted" : "One by one"} · {item.free} free · {item.out} out{item.lost ? ` · ${item.lost} lost` : ""}
      </p>

      {item.mode === "counted" ? (
        <div className="item-actions">
          <button className="ghost" disabled={item.free === 0} onClick={() => void run(() => api.shelfLost(item.id, 1), `One ${item.name} marked lost.`)}>
            One went missing
          </button>
          <button className="ghost" disabled={item.lost === 0} onClick={() => void run(() => api.shelfLost(item.id, -1), `One ${item.name} found.`)}>
            Found one
          </button>
          <button className="ghost" disabled={item.lost === 0} onClick={() => void run(() => api.writeOff(item.id), "The lost ones are written off.")}>
            Write off lost
          </button>
        </div>
      ) : (
        <>
          <ul className="tags">
            {item.tags
              .filter((t) => t.status !== "retired")
              .map((t) => (
                <li key={t.id} className={`tag ${t.status}`}>
                  <span>
                    {t.label} <span className="muted small">{t.out ? "out" : t.status === "lost" ? "lost" : "here"}</span>
                  </span>
                  {!t.out && (
                    <span className="tag-actions">
                      {t.status === "lost" ? (
                        <button className="ghost" onClick={() => void run(() => api.setTag(item.id, t.id, "ok"), `${t.label} found.`)}>
                          Found
                        </button>
                      ) : (
                        <button className="ghost" onClick={() => void run(() => api.setTag(item.id, t.id, "lost"), `${t.label} marked lost.`)}>
                          Lost
                        </button>
                      )}
                      <button className="ghost" onClick={() => void run(() => api.setTag(item.id, t.id, "retired"), `${t.label} retired.`)}>
                        Retire
                      </button>
                    </span>
                  )}
                </li>
              ))}
          </ul>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              const label = newTag.trim() || numberedTags(item.name.split(" ")[0], 1, item.tags.map((t) => t.label))[0];
              void run(() => api.patchItem(item.id, { addTags: [label] }), `${label} added.`).then((ok) => ok && setNewTag(""));
            }}
          >
            <input type="text" placeholder="New one's label (or leave blank for the next number)" maxLength={TAG_MAX} value={newTag} onChange={(e) => setNewTag(e.target.value)} />
            <button className="primary">Add</button>
          </form>
        </>
      )}

      <div className="item-delete">
        {confirmDelete ? (
          <>
            <span className="muted small">Take {item.name} off the list? The log keeps its history.</span>
            <button className="danger" onClick={() => void run(() => api.deleteItem(item.id), `${item.name} removed.`)}>
              Remove
            </button>
            <button className="ghost" onClick={() => setConfirmDelete(false)}>
              Keep
            </button>
          </>
        ) : (
          <button className="link" disabled={item.out > 0} title={item.out > 0 ? "Some are out" : undefined} onClick={() => setConfirmDelete(true)}>
            Remove from the list
          </button>
        )}
      </div>
    </div>
  );
}

function AddItem({ run }: { run: Run }) {
  const [name, setName] = useState("");
  const [mode, setMode] = useState<ItemMode>("counted");
  const [count, setCount] = useState("1");
  const [prefix, setPrefix] = useState("");

  const add = async (e: FormEvent) => {
    e.preventDefault();
    const n = Math.min(Number(count) || 0, MAX_OWNED);
    const stem = prefix.trim() || name.trim().split(" ")[0] || "#";
    const ok = await run(
      () => (mode === "counted" ? api.addItem({ name, mode, owned: n }) : api.addItem({ name, mode, tags: numberedTags(stem, Math.min(n, 200)) })),
      `${name.trim()} added.`,
    );
    if (ok) {
      setName("");
      setCount("1");
      setPrefix("");
    }
  };

  return (
    <form className="add-item" onSubmit={add}>
      <h3>Add an item</h3>
      <label>
        What is it?
        <input type="text" placeholder="Phone chargers, pool cues, blankets…" maxLength={NAME_MAX} value={name} onChange={(e) => setName(e.target.value)} required />
      </label>
      <div className="segmented" role="radiogroup" aria-label="How to track it">
        <button type="button" role="radio" aria-checked={mode === "counted"} className={mode === "counted" ? "on" : ""} onClick={() => setMode("counted")}>
          Just count them
        </button>
        <button type="button" role="radio" aria-checked={mode === "tagged"} className={mode === "tagged" ? "on" : ""} onClick={() => setMode("tagged")}>
          Each has a label
        </button>
      </div>
      <p className="muted small">
        {mode === "counted" ? "\"5 chargers, 2 out\": any one will do." : "\"Cue 3 is with Sam\": you want to know which one. Labels can be changed later."}
      </p>
      <div className="row">
        <label>
          How many?
          <input type="text" inputMode="numeric" maxLength={4} value={count} onChange={(e) => setCount(e.target.value.replace(/\D/g, ""))} />
        </label>
        {mode === "tagged" && (
          <label className="grow">
            Label them
            <input type="text" placeholder={`${name.trim().split(" ")[0] || "Cue"} 1, ${name.trim().split(" ")[0] || "Cue"} 2…`} maxLength={TAG_MAX - 4} value={prefix} onChange={(e) => setPrefix(e.target.value)} />
          </label>
        )}
      </div>
      <button className="primary big" disabled={!name.trim()}>
        Add
      </button>
    </form>
  );
}

const KIND_WORDS: Record<LogKind, string> = { out: "Lent", returned: "Returned", unreturned: "Never came back", lost: "Lost", found: "Found", retired: "Retired" };

function LogSection({ onError }: { onError: (err: unknown) => void }) {
  const [q, setQ] = useState("");
  const [page, setPage] = useState<LogPage | null>(null);
  useEffect(() => {
    const t = setTimeout(() => {
      api.log(q).then(setPage).catch(onError);
    }, 300);
    return () => clearTimeout(t);
  }, [q, onError]);
  return (
    <section id="log" className="card">
      <h2>Log</h2>
      <p className="muted">Every sign-out, return and change, kept {LOG_DAYS} days.</p>
      <input type="search" placeholder="Search an item, a label or a name" maxLength={60} value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search the log" />
      {page && (
        <>
          <p className="muted small">{page.total === 0 ? "Nothing found." : page.total > page.entries.length ? `The newest ${page.entries.length} of ${page.total}.` : `${page.total} entries.`}</p>
          <ul className="log">
            {page.entries.map((e, i) => (
              <li key={i}>
                <span className="log-when muted">{new Date(e.at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>
                <span className={`log-kind k-${e.kind}`}>{KIND_WORDS[e.kind]}</span>
                <span>
                  {e.qty > 1 ? `${e.qty} × ` : ""}
                  {e.itemName}
                  {e.tagLabel ? `: ${e.tagLabel}` : ""}
                  {e.who ? ` · ${e.who}` : ""}
                  {e.member ? " (member)" : ""}
                  {e.note ? <span className="muted"> · {e.note}</span> : null}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function SettingsSection({ onError, onSaved }: { onError: (err: unknown) => void; onSaved: () => void }) {
  const [s, setS] = useState<Settings>(DEFAULT_SETTINGS);
  const [info, setInfo] = useState<{ venueCountry: string | null; onBox: boolean } | null>(null);
  const [hours, setHours] = useState<DeskState["closing"]["source"] | null>(null);
  useEffect(() => {
    api
      .settings()
      .then((r) => {
        setS(r.settings);
        setInfo({ venueCountry: r.venueCountry, onBox: r.onBox });
      })
      .catch(onError);
    api
      .desk()
      .then((d) => setHours(d.closing.source))
      .catch(() => undefined);
  }, [onError]);

  const save = (e: FormEvent) => {
    e.preventDefault();
    api.saveSettings(s).then(onSaved).catch(onError);
  };

  const venueCountryName = COUNTRIES.find((c) => c.code === info?.venueCountry)?.name ?? info?.venueCountry;
  return (
    <section id="settings" className="card">
      <h2>Settings</h2>
      <form onSubmit={save} className="settings">
        <h3>Closing time</h3>
        <p className="muted small">
          {hours === "hours"
            ? "Closing time comes from the venue's business hours on the box. The time below is used only if those are taken away."
            : "The box has no business hours for this venue, so House Items uses the time below. Staff can always press \"We're closing\" on the desk."}
        </p>
        <div className="row">
          <label>
            Closes at
            <input type="time" value={s.closeTime} onChange={(e) => setS({ ...s, closeTime: e.target.value })} />
          </label>
          {s.closeTime && (
            <button type="button" className="link" onClick={() => setS({ ...s, closeTime: "" })}>
              No set time
            </button>
          )}
          <label>
            Warn this many minutes before
            <input type="text" inputMode="numeric" maxLength={3} value={String(s.leadMinutes)} onChange={(e) => setS({ ...s, leadMinutes: Math.min(LEAD_MAX, Number(e.target.value.replace(/\D/g, "")) || 0) })} />
          </label>
        </div>

        <h3>Phone numbers</h3>
        <label>
          Read numbers as
          <select value={s.country} onChange={(e) => setS({ ...s, country: e.target.value })}>
            <option value="">{venueCountryName ? `The venue's country (${venueCountryName})` : "United States"}</option>
            {COUNTRIES.map((c) => (
              <option key={c.code} value={c.code}>
                {c.name}
              </option>
            ))}
          </select>
        </label>

        {info && !info.onBox && (
          <>
            <h3>Name</h3>
            <label>
              Shown at the top of the pages
              <input type="text" maxLength={NAME_MAX} placeholder="House Items" value={s.name} onChange={(e) => setS({ ...s, name: e.target.value })} />
            </label>
          </>
        )}
        <button className="primary big">Save settings</button>
      </form>
    </section>
  );
}
