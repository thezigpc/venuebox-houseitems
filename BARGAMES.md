# Bar Games integration: House Items

**Level 2** (hosted, branded, connected): an app (`kind: "app"`) with no rooms and no commands.

- **SDK:** 0.34.1, vendored at `vendor/bargames-sdk-0.34.1.tgz` (member lookup needs box 0.53.0; 0.34.1 keeps the attention `count`).
- **Game kit:** 0.10.6, vendored at `vendor/bargames-gamekit-0.10.6.tgz` (the kit repo's `dist-pack` build).
- **Manifest:** [bargames.json](bargames.json), `houseitems` 0.1.0, port 3019, `"routing": { "basePath": true }`.

```
$ npx bargames validate .
! image: not pinned by digest; releases should use image@sha256:…
! routes.table: no TV view; this app can't be cast to TVs or used on idle TVs
✓ houseitems@0.1.0 (sdk level 2)

$ npx bargames check --game http://127.0.0.1:3119
✓ health /health → 200
✓ /__bargames/venue.json returns the box's branding ("House Items (mock)")
✓ /__bargames/theme.css served
✓ phone page (routes.player) / → 200
all checks passed
```

Both warnings are expected: releases aren't pinned by digest yet (no module does), and the app
has no TV page.

## What the box gives House Items, and what House Items uses

| Platform piece | Used for |
|---|---|
| `"members": { "lookup": true }`, `bg.members.lookup({ phone })`, `bg.members.access().lookup` | Staff type a guest's number at the desk; the box answers a display name, a masked number and "checked in today". Not `manage`, not `read`. The venue switches it on under Settings → Members → "Who can find a member by phone". Until then, off a box, or on an older box, the desk takes typed names only. |
| `"views"` (`desk`, touch, staff) and `bg.screen(req).view` | A screen at the bar plugged into the box runs the desk with no password. It reaches `/api/desk` only, never `/api/admin`. |
| `"adminLinks"` | "Lending desk" next to the app in the box admin, signed in as staff. |
| `routes.admin`, the kit's `adminRouter` with `trusted: bg.isStaff`, `venuePassword: bg.checkVenuePassword` | Box staff open `/admin` and `/desk` without a password; the box's admin password works too. |
| `venueOpen(ctx.venue, at)` | Closing time from the venue's business hours (`server/src/closing.ts`). Without hours: the app's own "Closes at" setting, and the staff's "We're closing" button. |
| `ctx.venue.timezone` | The venue's day (4 AM to 4 AM): what's still out at 4 AM "never came back". |
| `ctx.venue.country` | The country phone numbers are read in, unless staff pick another. |
| `bg.setAttention` | Tonight page: "3 items still out at closing" (warn, opens `/desk`) while closing and something's out; "2 items never came back" (info, opens `/admin#unreturned`). Sent only when the list changes. |
| `bg.emit` | `x-houseitems-still-out { count }`, once a night, when closing starts with things out. A number only: never who or what. For Home Assistant scenes. |
| `--venue-*` theme variables, `ctx.game.displayName` | The venue's colors and name on every page (fallbacks standalone). |
| The kit's `OnScreenKeyboard` | Typing names and numbers on a touch screen plugged into the box. |

**Not used:** rooms, commands, status beyond `{ rooms: [] }`, casting, `openHoursOnly` (staff need
the desk after closing, that's the point of it), `onSite` (staff only; the gateway lets staff in
from anywhere anyway).

**Telling the guest (SEAM):** `server/src/notifier.ts`. At closing (members with something out)
and at the night's end (members whose things never came back) the app calls
`GuestNotifier.notify({ reason, memberId, itemName, tagLabel?, qty, outAt })`. It does nothing
today: guest messaging isn't on the platform yet (GameBroker, 2026-12-14: the owner wants to
discuss it first). When it is, implement `GuestNotifier` with the box's call; nothing else changes.

## Verified (2026-12-14)

- **25 tests** (`npm test`): closing rules (box hours, last call, after closing, before opening,
  the app's own time, the staff's button, yesterday's press), lending and returns, the 4 AM
  rollover, lost/found/write-off, tags, the 90-day log, a restart, staff-only access, the desk
  screen, members lookup (found, nobody, bad number never reaching the box, 429, the venue
  saying no, an expired lookup), the Tonight items, the once-a-night event, the messaging seam,
  and no phone number in responses, data files, server output, events or attention.
- **Mock box, in a browser** (`e2e/desk.cjs`, 34 checks): all listed in CLAUDE.md. The mock box
  printed `lookup houseitems: 00000000000000a1`, `lookup houseitems: nobody`,
  `● event x-houseitems-still-out {"count":3}` and `attention [warn] 2 items still out at closing`.

**On the venue box (2026-12-17, reported by GameBroker):** 0.1.0 installed and on, box 0.53.0,
container healthy, the page answers 200 through the gateway, and the box's own checks pass. The box's
two notes match `validate`'s warnings: the image isn't pinned by digest, and there's no
`routes.table` (fine for a desk app).

**Not tested yet:** using the app on the real box (the desk, a loan, closing, the Tonight alert);
phone lookup there (the venue hasn't turned on Settings → Members for House Items, so until then
lookups are refused and the desk lends by typed name; the mock box allows lookup as soon as the
manifest declares it); and a real touch screen plugged into the box (the desk view was checked
with the mock's pretend screen).

## SDK requests

1. **Done in SDK 0.34.0 / box 0.53.0 (2026-12-14), in use:** a narrow members permission,
   `"members": { "lookup": true }`, so an app that puts things on a member's record doesn't need
   `manage` (the whole book).
2. **Fixed in SDK 0.34.1 (2026-12-14), in use:** `bg.setAttention` dropped `count`, so the
   Tonight badge number never reached the box. 0.34.1 keeps a whole number from 1 to 9999; no box
   update needed (the box reads `count` since 0.32.0). `server/test/box.test.ts` checks it arrives.
