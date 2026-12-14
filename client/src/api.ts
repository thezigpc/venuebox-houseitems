// HTTP helpers. Paths are written from the root ("/api/...") and go through bgUrl, which adds the
// prefix the page runs under on a box or behind a proxy ("/houseitems/api/..."; SDK 0.10.0).
// Staff pages send a bearer token kept in localStorage; the desk screen on a box needs none
// (the box tells the server which view the screen has).

import { bgUrl } from "@bargames/sdk/client";
import type { DeskAccess, DeskState, ItemInput, ItemPatch, ItemView, LendRequest, LogPage, LookupResult, NameCheck, PublicConfig, Settings, TagStatus } from "@houseitems/shared";

const TOKEN_KEY = "houseitems.staffToken";

export function getToken(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? "";
  } catch {
    return "";
  }
}

export function setToken(token: string): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* storage blocked: signed in until reload */
  }
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: Record<string, unknown> | null = null,
  ) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  const token = getToken();
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  let res: Response;
  try {
    res = await fetch(bgUrl(path), { method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: "no-store", credentials: "same-origin" });
  } catch {
    throw new ApiError("Can't reach the server. Check the Wi-Fi and try again.", 0);
  }
  const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok) throw new ApiError(typeof json?.error === "string" ? json.error : `The server answered ${res.status}.`, res.status, json);
  return json as T;
}

export interface AuthStatus {
  setupNeeded: boolean;
  configured: boolean;
  broken: boolean;
  authenticated: boolean;
  minPasswordLength: number;
  /** On a box: the box's admin password signs in; show the sign-in form first. */
  venueLogin?: boolean;
  /** Whether a separate password may be set now. False on a box unless staff. */
  setupAllowed?: boolean;
}

type WithState = { ok: true; state: DeskState };
type WithItem = { ok: true; item: ItemView };

export const api = {
  config: () => request<PublicConfig>("GET", "/api/config"),

  // the kit's admin sign-in
  status: () => request<AuthStatus>("GET", "/api/admin/status"),
  login: (password: string) => request<{ token: string }>("POST", "/api/admin/login", { password }),
  setup: (password: string) => request<{ token: string }>("POST", "/api/admin/setup", { password }),
  logout: () => request<unknown>("POST", "/api/admin/logout", {}),

  // the desk
  deskMe: () => request<DeskAccess>("GET", "/api/desk/me"),
  desk: () => request<DeskState>("GET", "/api/desk/state"),
  lookup: (phone: string) => request<LookupResult>("POST", "/api/desk/lookup", { phone }),
  nameCheck: (name: string) => request<NameCheck>("POST", "/api/desk/name-check", { name }),
  lend: (r: LendRequest) => request<WithState>("POST", "/api/desk/lend", r),
  returned: (loanId: string) => request<WithState>("POST", `/api/desk/loans/${encodeURIComponent(loanId)}/return`, {}),
  lost: (loanId: string) => request<WithState>("POST", `/api/desk/loans/${encodeURIComponent(loanId)}/lost`, {}),
  closing: (on: boolean) => request<WithState>("POST", "/api/desk/closing", { on }),

  // the admin
  addItem: (i: ItemInput) => request<WithItem>("POST", "/api/admin/items", i),
  patchItem: (id: string, p: ItemPatch) => request<WithItem>("PATCH", `/api/admin/items/${encodeURIComponent(id)}`, p),
  deleteItem: (id: string) => request<unknown>("DELETE", `/api/admin/items/${encodeURIComponent(id)}`),
  setTag: (id: string, tagId: string, status: TagStatus) => request<WithItem>("POST", `/api/admin/items/${encodeURIComponent(id)}/tags/${encodeURIComponent(tagId)}`, { status }),
  shelfLost: (id: string, delta: number) => request<WithItem>("POST", `/api/admin/items/${encodeURIComponent(id)}/lost`, { delta }),
  writeOff: (id: string) => request<WithItem>("POST", `/api/admin/items/${encodeURIComponent(id)}/write-off`, {}),
  settings: () => request<{ settings: Settings; venueCountry: string | null; onBox: boolean }>("GET", "/api/admin/settings"),
  saveSettings: (s: Settings) => request<{ ok: true; settings: Settings }>("PUT", "/api/admin/settings", s),
  log: (q: string) => request<LogPage>("GET", `/api/admin/log?q=${encodeURIComponent(q)}`),
};
