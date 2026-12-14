// "/desk": the lending desk. The iPad at the bar (signed-in staff), or a screen plugged into the
// box that staff gave the "desk" view (no password: the box vouches for the screen).
//
// Lend: tap an item, pick which one (tagged) or how many (counted), then the guest's phone number
// (a member, found by the box) or a typed name. Out now: one tap when it comes back. Closing:
// the banner, and the "We're closing" button.

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { digitsOnly, formatTyping, MAX_TYPED_DIGITS, NOTE_MAX, BORROWER_MAX, type DeskState, type FoundMember, type ItemView, type LoanView, type NameCheck } from "@houseitems/shared";
import { bgUrl } from "@bargames/sdk/client";
import { api, ApiError } from "../api";
import { StaffGate, type Staff } from "../StaffGate";
import { useVenue } from "../useVenue";
import { useGameName } from "../useGameName";

const POLL_MS = 5000;

export function DeskPage() {
  useVenue();
  const [access, setAccess] = useState<"staff" | "screen" | null | undefined>(undefined);
  useEffect(() => {
    api
      .deskMe()
      .then((r) => setAccess(r.access))
      .catch(() => setAccess(null));
  }, []);
  if (access === undefined) return <p className="muted center">Loading…</p>;
  // A box screen with the desk view needs no sign-in; everyone else signs in as staff.
  if (access === "screen") return <Desk />;
  return <StaffGate title="Lending desk">{(staff) => <Desk staff={staff} />}</StaffGate>;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function since(iso: string, now: number): string {
  const mins = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  if (h < 24) return `${h} h ${mins % 60 ? `${mins % 60} min` : ""}`.trim();
  return new Date(iso).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

const clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

function Desk({ staff }: { staff?: Staff }) {
  const name = useGameName();
  const [state, setState] = useState<DeskState | null>(null);
  const [error, setError] = useState("");
  const [lending, setLending] = useState<ItemView | null>(null);
  const [toast, setToast] = useState("");
  const [busy, setBusy] = useState("");

  const fail = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError && err.status === 401 && staff) return staff.expired();
      setError(err instanceof Error ? err.message : "That didn't work.");
    },
    [staff],
  );

  const load = useCallback(async () => {
    try {
      setState(await api.desk());
      setError("");
    } catch (err) {
      fail(err);
    }
  }, [fail]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
  }, [load]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(""), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  const act = async (key: string, fn: () => Promise<{ state: DeskState }>, done: string) => {
    setBusy(key);
    try {
      setState((await fn()).state);
      setToast(done);
      setError("");
    } catch (err) {
      fail(err);
    } finally {
      setBusy("");
    }
  };

  if (!state) return <div className="page center">{error ? <p className="error">{error}</p> : <p className="muted">Loading…</p>}</div>;

  const now = Date.parse(state.now);
  const outCount = state.out.reduce((n, l) => n + l.qty, 0);
  const lendable = state.items.filter((i) => i.owned > 0);

  return (
    <div className="desk">
      <header className="desk-head">
        <h1>{name}</h1>
        <div className="desk-head-actions">
          <ClosingButton state={state} busy={busy === "closing"} onToggle={(on) => void act("closing", () => api.closing(on), on ? "Closing time: the list of what's still out is below." : "Closing taken back.")} />
          {staff && (
            <>
              <a className="button ghost" href={bgUrl("/admin")}>
                Items
              </a>
              <button className="ghost" onClick={() => void staff.signOut()}>
                Sign out
              </button>
            </>
          )}
        </div>
      </header>

      {state.closing.active && (
        <div className={`closing-banner ${outCount ? "warn" : "ok"}`} role="status">
          <strong>{outCount ? `${plural(outCount, "item")} still out` : "Everything is back"}</strong>
          <span>
            {state.closing.reason === "staff" ? "Staff said it's closing time." : state.closing.closesAt ? `Closing at ${clock(state.closing.closesAt)}.` : "It's closing time."}
            {outCount ? " Ask for them back before people leave." : ""}
          </span>
        </div>
      )}
      {error && (
        <p className="error banner" role="alert">
          {error}
        </p>
      )}

      <div className="desk-body">
        <section className="lend" aria-labelledby="lend-h">
          <h2 id="lend-h">Lend something</h2>
          {lendable.length === 0 ? (
            <p className="muted">
              No items yet.{" "}
              {staff ? (
                <>
                  Add them under <a href={bgUrl("/admin")}>Items</a>.
                </>
              ) : (
                "Staff add them on the House Items admin page."
              )}
            </p>
          ) : (
            <div className="tiles">
              {lendable.map((it) => (
                <button key={it.id} className="tile" disabled={it.free === 0} onClick={() => setLending(it)}>
                  <span className="tile-name">{it.name}</span>
                  <span className="tile-count">{it.free === 0 ? "None left" : `${it.free} of ${it.owned - it.lost} free`}</span>
                </button>
              ))}
            </div>
          )}
        </section>

        <section className="out" aria-labelledby="out-h">
          <h2 id="out-h">
            Out now <span className="count">{outCount}</span>
          </h2>
          {state.out.length === 0 ? <p className="muted">Nothing is out.</p> : <LoanList loans={state.out} now={now} busy={busy} onReturn={(l) => void act(`r${l.id}`, () => api.returned(l.id), `${l.tagLabel ?? l.itemName} is back.`)} />}

          {state.unreturned.length > 0 && (
            <>
              <h2 className="unreturned-h">
                Never came back <span className="count">{state.unreturned.reduce((n, l) => n + l.qty, 0)}</span>
              </h2>
              <p className="muted small">Still out when an earlier night ended. Tap when one turns up, or mark it lost.</p>
              <LoanList
                loans={state.unreturned}
                now={now}
                busy={busy}
                onReturn={(l) => void act(`r${l.id}`, () => api.returned(l.id), `${l.tagLabel ?? l.itemName} is back.`)}
                onLost={(l) => void act(`l${l.id}`, () => api.lost(l.id), `${l.tagLabel ?? l.itemName} marked lost.`)}
              />
            </>
          )}
        </section>
      </div>

      {lending && (
        <LendSheet
          item={state.items.find((i) => i.id === lending.id) ?? lending}
          lookup={state.lookup}
          country={state.country}
          onClose={() => setLending(null)}
          onLent={(s, who) => {
            setState(s);
            setLending(null);
            setToast(`Lent to ${who}.`);
          }}
          onExpired={staff?.expired}
        />
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </div>
  );
}

function ClosingButton({ state, busy, onToggle }: { state: DeskState; busy: boolean; onToggle: (on: boolean) => void }) {
  if (state.closing.manual) {
    return (
      <button className="ghost" disabled={busy} onClick={() => onToggle(false)}>
        Not closing yet
      </button>
    );
  }
  if (state.closing.active) return null;
  return (
    <button className="closing-button" disabled={busy} onClick={() => onToggle(true)}>
      We're closing
    </button>
  );
}

function LoanList({ loans, now, busy, onReturn, onLost }: { loans: LoanView[]; now: number; busy: string; onReturn: (l: LoanView) => void; onLost?: (l: LoanView) => void }) {
  const [confirmLost, setConfirmLost] = useState("");
  return (
    <ul className="loans">
      {loans.map((l) => (
        <li key={l.id} className="loan">
          <div className="loan-what">
            <strong>
              {l.tagLabel ? `${l.itemName}: ${l.tagLabel}` : l.qty > 1 ? `${l.qty} × ${l.itemName}` : l.itemName}
            </strong>
            <span className="loan-who">
              {l.who.name}
              {l.who.member && <span className="badge">member</span>}
              {l.who.maskedPhone && <span className="muted"> {l.who.maskedPhone}</span>}
            </span>
            <span className="muted small">
              {since(l.outAt, now)}
              {l.note ? ` · ${l.note}` : ""}
            </span>
          </div>
          <div className="loan-actions">
            {onLost &&
              (confirmLost === l.id ? (
                <button className="danger" disabled={busy === `l${l.id}`} onClick={() => onLost(l)}>
                  Yes, lost
                </button>
              ) : (
                <button className="ghost" onClick={() => setConfirmLost(l.id)}>
                  Lost
                </button>
              ))}
            <button className="primary" disabled={busy === `r${l.id}`} onClick={() => onReturn(l)}>
              {onLost ? "It's back" : "Returned"}
            </button>
          </div>
        </li>
      ))}
    </ul>
  );
}

type Who = { kind: "phone" } | { kind: "name" };

function LendSheet({
  item,
  lookup,
  country,
  onClose,
  onLent,
  onExpired,
}: {
  item: ItemView;
  lookup: boolean;
  country: string;
  onClose: () => void;
  onLent: (s: DeskState, who: string) => void;
  onExpired?: () => void;
}) {
  const freeTags = useMemo(() => item.tags.filter((t) => t.status === "ok" && !t.out), [item]);
  const [tagId, setTagId] = useState(freeTags.length === 1 ? freeTags[0].id : "");
  const [qty, setQty] = useState(1);
  const [who, setWho] = useState<Who>({ kind: lookup ? "phone" : "name" });
  const [digits, setDigits] = useState("");
  const [member, setMember] = useState<FoundMember | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [name, setName] = useState("");
  const [nameCheck, setNameCheck] = useState<NameCheck | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const phoneRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Does someone by this name already have things? (Local to this app: no box call.)
  useEffect(() => {
    if (who.kind !== "name" || !name.trim()) return setNameCheck(null);
    const t = setTimeout(() => {
      api
        .nameCheck(name)
        .then(setNameCheck)
        .catch(() => setNameCheck(null));
    }, 400);
    return () => clearTimeout(t);
  }, [name, who.kind]);

  const fail = (err: unknown) => {
    if (err instanceof ApiError && err.status === 401 && onExpired) return onExpired();
    setError(err instanceof Error ? err.message : "That didn't work.");
  };

  // One lookup per press of Find, never per keystroke (the box limits lookups).
  const find = async (e: FormEvent) => {
    e.preventDefault();
    if (!digits || busy) return;
    setBusy(true);
    setError("");
    setNotFound(false);
    try {
      const r = await api.lookup(digits);
      if (r.found) setMember(r.member);
      else {
        setNotFound(true);
        if (r.error) setError(r.error);
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        // Lookup was switched off: carry on with a name.
        setWho({ kind: "name" });
        setTimeout(() => nameRef.current?.focus(), 0);
      }
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  const ready = (item.mode === "counted" || !!tagId) && (who.kind === "phone" ? !!member : !!name.trim());

  const lend = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError("");
    try {
      const r = await api.lend({
        itemId: item.id,
        ...(item.mode === "tagged" ? { tagId } : { qty }),
        ...(who.kind === "phone" && member ? { lookupId: member.lookupId } : { name }),
        ...(note.trim() ? { note } : {}),
      });
      onLent(r.state, who.kind === "phone" && member ? member.displayName : name.trim());
    } catch (err) {
      if (err instanceof ApiError && err.status === 410) setMember(null);
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  const switchTo = (k: Who["kind"]) => {
    setWho({ kind: k });
    setError("");
    setTimeout(() => (k === "phone" ? phoneRef : nameRef).current?.focus(), 0);
  };

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-h" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <h2 id="sheet-h">Lend {item.name}</h2>
          <button className="ghost" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>

        {item.mode === "tagged" ? (
          <fieldset className="step">
            <legend>Which one?</legend>
            {freeTags.length === 0 ? (
              <p className="muted">None left.</p>
            ) : (
              <div className="choices">
                {freeTags.map((t) => (
                  <button key={t.id} className={`choice ${tagId === t.id ? "on" : ""}`} aria-pressed={tagId === t.id} onClick={() => setTagId(t.id)}>
                    {t.label}
                  </button>
                ))}
              </div>
            )}
          </fieldset>
        ) : (
          <fieldset className="step">
            <legend>How many?</legend>
            <div className="stepper">
              <button className="step-btn" disabled={qty <= 1} onClick={() => setQty((q) => q - 1)} aria-label="One fewer">
                −
              </button>
              <span className="qty" aria-live="polite">
                {qty}
              </span>
              <button className="step-btn" disabled={qty >= item.free} onClick={() => setQty((q) => q + 1)} aria-label="One more">
                +
              </button>
              <span className="muted">{item.free} free</span>
            </div>
          </fieldset>
        )}

        <fieldset className="step">
          <legend>Who has it?</legend>
          {lookup && (
            <div className="segmented" role="tablist">
              <button role="tab" aria-selected={who.kind === "phone"} className={who.kind === "phone" ? "on" : ""} onClick={() => switchTo("phone")}>
                Phone number
              </button>
              <button role="tab" aria-selected={who.kind === "name"} className={who.kind === "name" ? "on" : ""} onClick={() => switchTo("name")}>
                Name
              </button>
            </div>
          )}

          {who.kind === "phone" ? (
            member ? (
              <div className="member">
                <div>
                  <strong>{member.displayName}</strong>
                  {member.maskedPhone && <span className="muted"> {member.maskedPhone}</span>}
                  <div className="small">{member.checkedInRecently ? <span className="ok-text">Checked in today</span> : <span className="muted">Not checked in today</span>}</div>
                  {(member.out > 0 || member.unreturned > 0) && (
                    <div className="warn-text small">
                      {member.out > 0 && `Has ${plural(member.out, "item")} out tonight. `}
                      {member.unreturned > 0 && `Has ${plural(member.unreturned, "item")} that never came back.`}
                    </div>
                  )}
                </div>
                <button
                  className="ghost"
                  onClick={() => {
                    setMember(null);
                    setDigits("");
                    setTimeout(() => phoneRef.current?.focus(), 0);
                  }}
                >
                  Someone else
                </button>
              </div>
            ) : (
              <form className="row" onSubmit={find}>
                <input
                  ref={phoneRef}
                  type="tel"
                  inputMode="tel"
                  autoComplete="off"
                  aria-label="Guest's phone number"
                  placeholder="Their phone number"
                  maxLength={24}
                  value={formatTyping(digits, country)}
                  onChange={(e) => {
                    setDigits(digitsOnly(e.target.value).slice(0, MAX_TYPED_DIGITS));
                    setNotFound(false);
                    setError("");
                  }}
                  autoFocus
                />
                <button className="primary" disabled={!digits || busy}>
                  Find
                </button>
              </form>
            )
          ) : (
            <input
              ref={nameRef}
              type="text"
              aria-label="Guest's name"
              placeholder="Their name"
              maxLength={BORROWER_MAX}
              autoComplete="off"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void lend()}
              autoFocus={!lookup}
            />
          )}
          {notFound && !error && (
            <p className="muted small">
              No member with that number.{" "}
              <button className="link" onClick={() => switchTo("name")}>
                Type their name instead
              </button>
            </p>
          )}
          {who.kind === "name" && nameCheck && (nameCheck.out > 0 || nameCheck.unreturned > 0) && (
            <p className="warn-text small">
              Someone called {name.trim()} has {nameCheck.out > 0 ? `${plural(nameCheck.out, "item")} out` : ""}
              {nameCheck.out > 0 && nameCheck.unreturned > 0 ? " and " : ""}
              {nameCheck.unreturned > 0 ? `${plural(nameCheck.unreturned, "item")} that never came back` : ""}.
            </p>
          )}
        </fieldset>

        <label className="step note">
          Note <span className="muted small">(optional: "kept their ID", "table 6")</span>
          <input type="text" maxLength={NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} autoComplete="off" />
        </label>

        {error && <p className="error">{error}</p>}
        <button className="primary big" disabled={!ready || busy} onClick={() => void lend()}>
          {item.mode === "counted" && qty > 1 ? `Lend ${qty}` : "Lend it"}
        </button>
      </div>
    </div>
  );
}
