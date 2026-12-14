// What the server keeps and what it sends the pages.
//
// Personal data: a loan names its borrower by the box's member id (with the display name and
// masked number the box gave at lending time) or by a name staff typed. A full phone number is
// never kept, never logged and never sent to a page.

/** Counted: "5 chargers, 2 out". Tagged: each one has its own label ("Cue #3"). Chosen per item. */
export type ItemMode = "counted" | "tagged";

/** One tagged thing. Retired ones stay for the log's sake but are never lent again. */
export type TagStatus = "ok" | "lost" | "retired";

export interface Tag {
  id: string;
  label: string;
  status: TagStatus;
}

export interface Item {
  id: string;
  name: string;
  mode: ItemMode;
  /** Counted items: how many the venue has (lost ones included until staff retire them). */
  owned: number;
  /** Counted items: how many are lost (never came back, or went missing on the shelf). */
  lost: number;
  /** Tagged items: the things themselves. Empty for counted items. */
  tags: Tag[];
  createdAt: number;
}

/** Who has it: a member the box found by phone, or a name staff typed. */
export type Borrower =
  | { kind: "member"; memberId: string; displayName: string; maskedPhone?: string }
  | { kind: "name"; name: string };

/** "out": lent tonight. "unreturned": still out when the venue's day ended (4 AM). */
export type LoanState = "out" | "unreturned";

export interface Loan {
  id: string;
  itemId: string;
  /** Tagged items: which one. */
  tagId?: string;
  /** Counted items: how many (tagged: always 1). */
  qty: number;
  who: Borrower;
  /** "Kept their ID", "table 6". Staff only. */
  note?: string;
  outAt: number;
  state: LoanState;
}

export type LogKind = "out" | "returned" | "unreturned" | "lost" | "found" | "retired";

/** One line of the 90-day log. Names only: never a number. */
export interface LogEntry {
  at: number;
  kind: LogKind;
  itemId: string;
  itemName: string;
  tagLabel?: string;
  qty: number;
  /** The borrower's name as staff saw it (absent for shelf changes). */
  who?: string;
  memberId?: string;
  note?: string;
  /** "staff" or "screen:<box screen id>". */
  by: string;
}

// ------------------------------------------------------------------ what pages get

export interface PublicConfig {
  gameName: string;
}

export interface TagView {
  id: string;
  label: string;
  status: TagStatus;
  /** On a loan right now (out or never came back). */
  out: boolean;
}

export interface ItemView {
  id: string;
  name: string;
  mode: ItemMode;
  /** How many the venue has in use: counted owned, or tags not retired. */
  owned: number;
  /** Lent and not back (tonight's and earlier nights'). */
  out: number;
  lost: number;
  /** Ready to lend now. */
  free: number;
  tags: TagView[];
}

export interface BorrowerView {
  name: string;
  member: boolean;
  maskedPhone?: string;
}

export interface LoanView {
  id: string;
  itemId: string;
  itemName: string;
  tagLabel?: string;
  qty: number;
  who: BorrowerView;
  note?: string;
  outAt: string;
  state: LoanState;
}

export type ClosingReason = "staff" | "hours" | "time";

export interface ClosingView {
  /** It's closing time (or staff said so): items still out raise the alert. */
  active: boolean;
  reason?: ClosingReason;
  /** When the venue closes tonight, when anyone knows (box hours or the app's own time). */
  closesAt?: string;
  /** Staff pressed "We're closing" today (they can take it back). */
  manual: boolean;
  /** Where closing time comes from: the box's business hours, the app's own time, or nothing. */
  source: "hours" | "time" | "none";
}

export interface DeskState {
  items: ItemView[];
  /** Out tonight, newest first. */
  out: LoanView[];
  /** Never came back from an earlier night, newest first. */
  unreturned: LoanView[];
  closing: ClosingView;
  /** Staff can find a member by phone (on a box, with the venue's OK). */
  lookup: boolean;
  /** The country phone numbers are read in ("US"). */
  country: string;
  now: string;
}

/** A member the box found from the number staff typed. The number itself never comes back. */
export interface FoundMember {
  /** Hand back with the loan: the server keeps who it was for ten minutes. */
  lookupId: string;
  displayName: string;
  maskedPhone?: string;
  checkedInRecently: boolean;
  /** Things this member has right now, and ones that never came back. */
  out: number;
  unreturned: number;
}

export type LookupResult = { found: true; member: FoundMember } | { found: false; error?: string };

export interface LendRequest {
  itemId: string;
  tagId?: string;
  qty?: number;
  /** A member from /lookup... */
  lookupId?: string;
  /** ...or a typed name. */
  name?: string;
  note?: string;
}

/** Someone with this typed name already has things (same name, any case). */
export interface NameCheck {
  out: number;
  unreturned: number;
}

export interface DeskAccess {
  /** "staff": signed in. "screen": the box screen staff gave the desk view. null: neither. */
  access: "staff" | "screen" | null;
}

export interface ItemInput {
  name: string;
  mode: ItemMode;
  /** Counted items. */
  owned?: number;
  /** Tagged items: labels for new tags ("Cue 1", "Cue 2"...). */
  tags?: string[];
}

export interface ItemPatch {
  name?: string;
  /** Counted items. */
  owned?: number;
  /** Tagged items: more tags. */
  addTags?: string[];
  /** Tagged items: rename one. */
  renameTag?: { id: string; label: string };
}

export interface LogPage {
  entries: (Omit<LogEntry, "at" | "memberId"> & { at: string; member: boolean })[];
  total: number;
}
