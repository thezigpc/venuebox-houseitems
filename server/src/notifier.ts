// SEAM: telling the guest. The one place a "you still have our charger" message would go.
//
// The platform has no guest messaging yet (texts, email): it's its own component and the owner
// wants to discuss it first (2026-12-14). Until then the app runs fully without it, and this
// does nothing. When messaging arrives, implement GuestNotifier with the box's call and pass it
// to createApp; nothing else in the app has to change.
//
// Only members can be told (a typed name has no way to reach them), and the notice carries the
// member id, never contact: the box would look the member up and check their consent itself.

export interface GuestNotice {
  /** "closing": it's closing time and they still have it. "unreturned": the night ended without it. */
  reason: "closing" | "unreturned";
  memberId: string;
  itemName: string;
  tagLabel?: string;
  qty: number;
  /** When they borrowed it (epoch ms). */
  outAt: number;
}

export interface GuestNotifier {
  notify(notice: GuestNotice): Promise<void> | void;
}

/** No messaging on the platform yet: nobody is told. */
export const noGuestMessaging: GuestNotifier = { notify: () => undefined };
