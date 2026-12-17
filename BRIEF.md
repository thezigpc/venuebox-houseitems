# Venuebox House Items: brief

**Status: 0.1.0 built (2026-12-14)**, tested on this PC and on a mock box. It's on GitHub
(thezigpc/venuebox-houseitems, since 2026-12-17). It isn't published as an image or installed on
the venue box yet: those wait for the owner. See CLAUDE.md and BARGAMES.md.

**You would be building a box-only app module** for the Bar Games box (the "Venuebox"
prefix means it only works on a box). The platform lives in `C:\CodeProjects\GameBroker`
(public repo thezigpc/venueplay). The name, "House Items" (`VenueboxHouseItems`), was
picked by the owner on 2026-12-14.

## The idea (from Justin, 2026-12-14)

Guests borrow things while they're at the bar: charging blocks, pool cue balls and the
like. Staff lend an item to a guest, and the app keeps track of who has what so it comes
back.

## Decided so far

- **Who borrows:** the guest gives their phone number (the box's members system), and
  staff issue them an item.
- **No members system at the venue:** staff type a name instead of a phone number.
- **Generic items:** each venue sets up its own house items, any number and any kind.
  Examples the owner gave (ideas only, not a fixed list; nothing is built in): pool cues
  and cue balls, phone chargers, darts, blankets.
- **Counted or tagged is a setting** (2026-12-14): the venue chooses whether an item is
  just counted ("5 chargers, 2 out") or tracked one by one ("charger #3").
- **Closing time:** items still out at closing raise an alert for the staff, and the
  staff see it in the app. "Closing" comes from the venue's business hours on the box or
  from staff, and staff have a place in the app to check what is still out at any time.
- **Telling the guest** (2026-12-14): the guest might get an alert, a text or an email
  about an item they still have, but only if the box has messaging turned on. Messaging
  (texts, email) is its own platform component and hasn't been designed or discussed yet.
  Build this app so it works with no messaging at all, and leave one clean place where
  a "tell the guest" call would go.
- **Could also be an inventory tracker** (2026-12-14, an idea the name opened up): a
  venue that wants to can use the same list to keep track of the things it owns (how
  many it has, how many are out, what went missing), not only who has what tonight. This
  is optional: a venue that only wants sign-outs never has to touch it.

## Answered by the owner (2026-12-14)

- **Inventory goes as far as counts and missing.** Each item records how many the venue
  owns, how many are out, and how many are lost. Staff can mark one lost, found again or
  retired. There's no stock, condition or "where it's kept" tracking, and nothing for
  things that are never signed out.
- **Counted or tagged is chosen per item.** Chargers can be counted ("5, 2 out") while
  pool cues are tagged ("Cue #3"), at the same venue.
- **Closing time:**
  - With business hours on the box, the alert starts at closing (`bg.venueOpen()`).
  - Without them, the app's own settings hold an optional fallback closing time.
  - The staff's "We're closing" button works at any time either way.
- **Where the closing alert shows:**
  - In this app.
  - On the box's Tonight page, through its "needs attention" list (`bg.setAttention`):
    "3 items still out", with a badge and an Open link into the app.
  - Never as a staff announcement, because guests see those.
- **A guest doesn't have to be checked in.**
  - Staff type a phone number. If it belongs to a member, the item goes on that member
    (shown by display name and masked number, with "checked in today" as a hint).
  - If not, staff type a name. Nobody is turned away.
- **What's kept:**
  - Every sign-out and return goes in a log staff can search, kept for 90 days.
  - Items that never came back stay on a "not returned" list until staff mark them found
    or lost.
  - When that guest borrows again, staff see "has 1 item not returned".
- **Phone lookup:**
  - The owner first chose to declare `"members": { "manage": true }` until a narrower
    permission existed. An SDK request asked GameBroker for one, and **it shipped in SDK
    0.34.0 and box 0.53.0, which is on the venue box (2026-12-14)**. So 0.1.0 declares
    `lookup` only, never `manage`:
    - The manifest declares `"members": { "lookup": true }`, and the venue switches it on
      under Settings → Members.
    - `bg.members.lookup({ phone })` → `{ memberId, displayName, maskedPhone?,
      checkedInRecently } | undefined`.
    - Limits: 30 lookups a minute, and 20 that find nobody in 10 minutes, then 429. Look up
      only when staff submit the number, never per keystroke.
    - When `bg.members.access().lookup` is false (the venue hasn't switched the app on, an
      older box, or off a box), staff type a name. There's no fallback to `find`.
    - Lookup needs no `members.read`: `bg.describeMember(id)` covers showing a stored id
      later. Check this against the SDK when building.
  - Until the venue approves, or off a box, staff type names.

## Platform pieces to read when it starts

- `C:\CodeProjects\GameBroker\docs\SDK.md`, `docs\MEMBERS.md` and
  `integration\README.md` (vendor the newest SDK from `integration/`).
- Members: looking a guest up by phone needs the manifest's members permission and the
  venue's approval. **Never log or display a full phone number** where other guests can
  see it.
- Business hours: `venueOpen()` in the SDK is the one rule for open/closed.
- Patterns to copy (don't edit them): `C:\CodeProjects\VenueboxCheckIn` (phone entry,
  staff page, members) and `C:\CodeProjects\VenueboxPhotoWall` (app module layout, `/data`
  storage, Docker and publishing).
- **Don't edit** GameBroker, GameKit or other modules. Send platform needs to the
  GameBroker session as "SDK requests".
