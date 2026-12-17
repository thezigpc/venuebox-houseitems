# House Items: project notes

Staff lend house items (a phone charger, a cue ball, darts, a blanket) to a guest by phone number
(a venue member, found by the box) or by a typed name, and the app keeps track until each one
comes back. Items still out at closing raise an alert in the app and on the box's Tonight page.
The same list is the venue's simple inventory: how many it has, how many are out, what's lost.
An **app module for a Bar Games box** (`kind: "app"`, id `houseitems`, port 3019; the "Venuebox"
prefix means it's built for a box). It also runs standalone for development, with typed names only.

**Three rules hold in every change:**
1. **Phone numbers are personal data.** Staff type one at the desk. The server reads it as
   E.164 only to call `bg.members.lookup`, and then forgets it. It is never stored, logged, put
   in an event or sent to a page. A loan keeps the member id plus the display name and *masked*
   number the box answered. Guests never see anything about anyone: every route that names a
   borrower is staff-only. `server/test/box.test.ts` "no phone number is ever keptâ€¦" checks the
   responses, the data files, the server output, events and attention.
2. **Least access to members.** The manifest declares `"members": { "lookup": true }` only
   (SDK 0.34.0+, box 0.53.0), never `manage` or `read`. That's why loans keep the display name:
   `describeMember` would need `read`. One lookup per press of Find, never per keystroke (the
   box allows 30 a minute, and 20 misses in 10 minutes).
3. **The desk is staff only.** `/api/desk` takes a staff session, or a box screen whose signed
   view is `desk` (`bg.screen(req).view`, SDK 0.27.0; `deskAccess` in `app.ts`). `/api/admin` takes
   a staff session only (the kit's admin: box staff sign-in, the box's password, or the app's own).

## Where things are
- Brief and the owner's decisions: `BRIEF.md`. Box integration report: `BARGAMES.md`.
- Platform: `C:\CodeProjects\GameBroker` (docs/SDK.md, docs/MEMBERS.md, integration/README.md).
  **Don't edit it**, nor GameKit (`C:\CodeProjects\GameKit`) or other modules. Platform needs go to
  the GameBroker session (ListAgents; its name starts with "GameBroker") as "SDK requests".
- Pattern sources (read only): `C:\CodeProjects\VenueboxCheckIn` (staff gate, desk-view access,
  phone parsing), `C:\CodeProjects\VenueboxPhotoWall` (layout, Docker, attention).
- Vendored: `vendor/bargames-sdk-0.34.1.tgz`, `vendor/bargames-gamekit-0.10.6.tgz`. New versions
  arrive under new file names; update both package.json entries (server and client), never
  overwrite a tarball (the lockfile pins its hash).

## Layout
npm workspaces, TypeScript, Express 4, React 18 + Vite 5, Node 22, tests with `node:test` via tsx.
- `shared/`: types (`Item`, `Loan`, `Borrower`, the views), settings and input limits
  (`settings.ts`: `cleanItemInput`, `cleanSettings`, `numberedTags`), phone parsing (`phone.ts`, from
  Check-in), the 4 AM day start (`day.ts`).
- `server/`:
  - `ledger.ts`: the rules. Items (counted: owned/lost; tagged: tags `ok`/`lost`/`retired`), loans
    (`out` â†’ `unreturned` at the 4 AM rollover), lending, returns, lost and found, write-off.
    Synchronous in memory, saved to `items.json` / `loans.json` after each change.
  - `logBook.ts`: `log.jsonl`, kept 90 days (`LOG_DAYS`), searched in memory.
  - `closing.ts`: `closingState()`, pure. Box hours first (`venueOpen`), else the app's own
    `closeTime`, plus the staff's button; `leadMinutes` early; lasts until 4 AM.
  - `app.ts`: routes, `tick()` (rollover, closing, the once-a-night event, attention), the lookup
    cache (`found`: a one-off `lookupId` for 10 minutes, so the page never names a member itself).
  - `bargames.ts`: the event name, `lookupAccess` (cached a minute), `attentionReporter`.
  - `notifier.ts`: **SEAM** `GuestNotifier`, the one place a "tell the guest" call goes once the
    platform has messaging. A no-op now; gets the member id and the item, never contact.
- `client/`: `/` HomePage (guests: "ask the staff"), `/desk` DeskPage, `/admin` AdminPage (items,
  never came back, log, settings). `StaffGate` is Check-in's.

## Data (`DATA_DIR`, `/data` in the container)
`items.json`, `loans.json`, `log.jsonl`, `state.json` (today's "We're closing" press and the day
the still-out event went), `settings.json`, `admin.json`. A damaged items/loans file stops the
app from starting rather than being overwritten.

## Testing on this PC
- `npm test` (25 tests), `npm run typecheck`, `npm run build`, `npx bargames validate .`.
- Mock box (from Git Bash, `MSYS_NO_PATHCONV=1` or `/houseitems` becomes a Windows path):
  `MSYS_NO_PATHCONV=1 npx bargames mock-box . --base /houseitems --game http://127.0.0.1:3119 --port 7289 --core-port 7299`,
  then `MSYS_NO_PATHCONV=1 BG_GAME_ID=houseitems BG_CORE_URL=http://127.0.0.1:7299 BG_GAME_TOKEN=dev-token PORT=3119 BG_BASE_PATH=/houseitems DATA_DIR='C:\â€¦\a fresh folder' node server/dist/index.js`
  (`DATA_DIR` a **Windows** path). `npx bargames check --game http://127.0.0.1:3119`.
- Browser check: `e2e/desk.cjs` (Playwright; install it outside the repo, e.g. in the scratchpad,
  and run it there with `CHROME=<chromium path>` if its own browser version isn't installed). It
  needs a fresh data folder. 34 checks: guest, box staff sign-in, items, lend by phone (Sam,
  +1 828 555 0142 on the mock) and by name, closing, return, the desk screen with no password,
  iPad landscape and portrait, a phone, 44/56 px targets, no full number on any page.
- On the mock: staff sign-in `http://localhost:7289/houseitems/__bargames/staff?next=/houseitems/admin`;
  `/houseitems/__bargames/dev/screen?name=Bar&touch=1&view=desk` makes the browser the desk screen;
  `/__bargames/dev/hours?state=closes&in=20` sets closing in 20 minutes.
- Stopping a backgrounded mock box can leave its node process holding the ports: check
  `Get-NetTCPConnection -LocalPort 7289` and stop only a process whose command line is this repo's.
- Other sessions run servers too: check ports are free first, and stop only your own PIDs.

## Releases
Repo: https://github.com/thezigpc/venuebox-houseitems (public, `main`; the owner asked for it
2026-12-17). **0.1.0 is published** (owner's OK 2026-12-17, run 49995550000) and pulls without a
GitHub sign-in; GameBroker installed it on the venue box the same day. For a new version: bump `version` and the `image`
tag together, and push only once the owner OKs publishing it. **Any push to `main` that touches
`bargames.json` builds and publishes the image** (`.github/workflows/publish-image.yml`); don't
push such a change before the owner says to publish. The workflow's comment says a new repo's
first push skips the filter, but here it didn't: that run started and was cancelled at 15 s,
before anything was published (2026-12-17). To publish 0.1.0 without a change:
`gh workflow run publish-image.yml`. Then make the package public on GHCR (integration guide
step 10).
