// House Items 0.1.0 browser check on the mock box (gateway :7289, base /houseitems, game :3119).
// Guest, staff sign-in, admin (items), the desk at iPad sizes (lend by phone and by name, return,
// closing), the box's desk screen without a password, a phone, tap sizes, no full number shown.
const { chromium } = require("playwright");
const path = require("path");

const GW = "http://localhost:7289";
const BASE = `${GW}/houseitems`;
const SHOTS = process.env.SHOTS || path.join(__dirname, "shots");
const CHROME = process.env.CHROME || undefined; // Playwright's own Chromium, or a path to another
require("fs").mkdirSync(SHOTS, { recursive: true });

let fails = 0;
let passes = 0;
const check = (ok, what) => {
  if (ok) passes++;
  else fails++;
  console.log(`${ok ? "✓" : "✗"} ${what}`);
};

async function tapSizes(page, label) {
  const small = await page.$$eval("button, a.button, .jump a, input, select", (els) =>
    els
      .filter((e) => {
        const r = e.getBoundingClientRect();
        const s = getComputedStyle(e);
        return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && !e.classList.contains("link");
      })
      .map((e) => ({ t: (e.textContent || e.getAttribute("aria-label") || e.getAttribute("placeholder") || e.tagName).trim().slice(0, 30), h: Math.round(e.getBoundingClientRect().height) }))
      .filter((x) => x.h < 44),
  );
  check(small.length === 0, `${label}: every control at least 44 px tall${small.length ? " — " + JSON.stringify(small) : ""}`);
}

async function noScrollX(page, label) {
  const w = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  check(w[0] <= w[1], `${label}: no sideways scroll (${w[0]} ≤ ${w[1]})`);
}

async function noFullNumber(page, label) {
  const text = await page.evaluate(() => document.body.innerText);
  check(!/8285550142|828.555.0142|555.0142/.test(text.replace(/\(•+\) •+-0142/g, "")), `${label}: no full phone number on the page`);
}

(async () => {
  const browser = await chromium.launch(CHROME ? { executablePath: CHROME } : {});
  const errors = [];

  // ---------------------------------------------------------------- a guest
  const guestCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const guest = await guestCtx.newPage();
  guest.on("pageerror", (e) => errors.push(`guest: ${e.message}`));
  await guest.goto(`${BASE}/`);
  await guest.waitForSelector("h1");
  check((await guest.textContent("body")).includes("Ask the staff"), "guest home page says ask the staff");
  await guest.goto(`${BASE}/desk`);
  await guest.waitForSelector("form.auth");
  check(await guest.isVisible("text=Sign in"), "a guest on /desk gets the staff sign-in, nothing else");
  await guest.screenshot({ path: path.join(SHOTS, "guest-desk.png") });

  // ---------------------------------------------------------------- staff on the iPad (landscape)
  const ipad = await browser.newContext({ viewport: { width: 1180, height: 820 }, deviceScaleFactor: 2, hasTouch: true });
  const p = await ipad.newPage();
  p.on("pageerror", (e) => errors.push(`ipad: ${e.message}`));
  p.on("response", (r) => r.status() >= 500 && errors.push(`ipad ${r.status()} ${r.url()}`));
  await p.goto(`${BASE}/__bargames/staff?next=/houseitems/admin`);
  await p.waitForSelector("#items");
  check(true, "box staff land on the admin page without a password");

  // Items
  await p.fill(".add-item input[placeholder^='Phone chargers']", "Phone chargers");
  await p.fill(".add-item label:has-text('How many') input", "5");
  await p.click(".add-item button.big");
  await p.waitForFunction(() => [...document.querySelectorAll(".item-card input")].some((i) => i.value === "Phone chargers"));
  await p.fill(".add-item input[placeholder^='Phone chargers']", "Pool cues");
  await p.click(".add-item [role=radio]:has-text('Each has a label')");
  await p.fill(".add-item label:has-text('How many') input", "3");
  await p.fill(".add-item label:has-text('Label them') input", "Cue");
  await p.click(".add-item button.big");
  await p.waitForSelector(".item-card:has-text('Cue 3')");
  check(true, "admin adds a counted item (5 chargers) and a tagged one (Cue 1-3)");
  await tapSizes(p, "admin (iPad)");
  await noScrollX(p, "admin (iPad)");
  await p.screenshot({ path: path.join(SHOTS, "admin-ipad.png"), fullPage: true });

  // The desk
  await p.click("a:has-text('Lending desk')");
  await p.waitForSelector(".tile");
  check((await p.textContent(".tile:has-text('Phone chargers')")).includes("5 of 5 free"), "desk shows 5 of 5 chargers free");
  const tileH = await p.$eval(".tile", (e) => e.getBoundingClientRect().height);
  check(tileH >= 56, `item tiles are big (${Math.round(tileH)} px)`);
  await tapSizes(p, "desk (iPad landscape)");

  // Lend 2 chargers to Sam by phone
  await p.click(".tile:has-text('Phone chargers')");
  await p.waitForSelector(".sheet");
  check(await p.isVisible(".segmented [aria-selected=true]:has-text('Phone number')"), "the sheet starts on the phone number (lookup is on)");
  await p.click(".step-btn[aria-label='One more']");
  await p.fill(".sheet input[type=tel]", "8285550142");
  check((await p.inputValue(".sheet input[type=tel]")) === "(828) 555-0142", "the number formats as it's typed");
  await p.click(".sheet button:has-text('Find')");
  await p.waitForSelector(".member");
  const memberText = await p.textContent(".member");
  check(memberText.includes("(•••) •••-0142"), `the box's answer shows a masked number (${memberText.replace(/\s+/g, " ").trim()})`);
  await noFullNumber(p, "lend sheet after Find");
  await tapSizes(p, "lend sheet (iPad)");
  await p.screenshot({ path: path.join(SHOTS, "lend-sheet-member.png") });
  const lendH = await p.$eval(".sheet button.big", (e) => e.getBoundingClientRect().height);
  check(lendH >= 56, `Lend button is a main button (${Math.round(lendH)} px)`);
  await p.click(".sheet button.big");
  await p.waitForSelector(".toast");
  check((await p.textContent(".toast")).startsWith("Lent to"), `toast: ${await p.textContent(".toast")}`);
  await p.waitForSelector(".loan:has-text('2 × Phone chargers')");

  // Nobody with that number
  await p.click(".tile:has-text('Pool cues')");
  await p.fill(".sheet input[type=tel]", "8285550199");
  await p.click(".sheet button:has-text('Find')");
  await p.waitForSelector("text=No member with that number");
  check(true, "an unknown number says so and offers a name");
  await p.click("button.link:has-text('Type their name instead')");
  await p.click(".choice:has-text('Cue 2')");
  await p.fill(".sheet input[aria-label=\"Guest's name\"]", "Ann");
  await p.fill(".sheet .note input", "kept her ID");
  await p.click(".sheet button.big");
  await p.waitForSelector(".loan:has-text('Cue 2')");
  check((await p.textContent(".loan:has-text('Cue 2')")).includes("kept her ID"), "Ann's cue is out, with the note");
  check((await p.textContent(".tile:has-text('Pool cues')")).includes("2 of 3 free"), "2 of 3 cues free");

  // Same name again: the desk warns
  await p.click(".tile:has-text('Phone chargers')");
  await p.click(".segmented button:has-text('Name')");
  await p.fill(".sheet input[aria-label=\"Guest's name\"]", "ann");
  await p.waitForSelector("text=Someone called ann has 1 item out");
  check(true, "a typed name someone already used warns staff");
  await p.click(".sheet-head button[aria-label=Close]");

  // Closing
  await p.click("button:has-text(\"We're closing\")");
  await p.waitForSelector(".closing-banner");
  check((await p.textContent(".closing-banner")).includes("3 items still out"), `closing banner: ${(await p.textContent(".closing-banner")).trim()}`);
  await noFullNumber(p, "desk with loans");
  await noScrollX(p, "desk (iPad landscape)");
  await p.screenshot({ path: path.join(SHOTS, "desk-ipad-landscape-closing.png") });

  // Return Ann's cue
  await p.click(".loan:has-text('Cue 2') button:has-text('Returned')");
  await p.waitForFunction(() => document.querySelector(".closing-banner")?.textContent.includes("2 items still out"));
  check(true, "returning the cue leaves 2 items still out");

  // Portrait iPad
  await p.setViewportSize({ width: 820, height: 1180 });
  await p.waitForTimeout(200);
  await tapSizes(p, "desk (iPad portrait)");
  await noScrollX(p, "desk (iPad portrait)");
  await p.screenshot({ path: path.join(SHOTS, "desk-ipad-portrait.png") });

  // Log on the admin page
  await p.goto(`${BASE}/admin#log`);
  await p.waitForSelector(".log li");
  const logText = await p.textContent(".log");
  check(logText.includes("Big Sam") && logText.includes("Ann") && logText.includes("Returned"), "the log lists the loans and the return");
  await noFullNumber(p, "admin log");

  // ---------------------------------------------------------------- the box's desk screen (no password)
  const screenCtx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const s = await screenCtx.newPage();
  s.on("pageerror", (e) => errors.push(`screen: ${e.message}`));
  await s.goto(`${BASE}/__bargames/dev/screen?name=Bar&touch=1&view=desk`);
  await s.goto(`${BASE}/desk`);
  await s.waitForSelector(".tile", { timeout: 8000 }).catch(() => undefined);
  const onDesk = await s.isVisible(".tile");
  check(onDesk, "a box screen with the desk view opens the desk with no sign-in");
  if (onDesk) check(!(await s.isVisible("button:has-text('Sign out')")), "the desk screen has no Sign out (it isn't signed in)");
  await s.screenshot({ path: path.join(SHOTS, "desk-box-screen.png") });

  // ---------------------------------------------------------------- staff on a phone
  const phoneCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  const ph = await phoneCtx.newPage();
  ph.on("pageerror", (e) => errors.push(`phone: ${e.message}`));
  await ph.goto(`${BASE}/__bargames/staff?next=/houseitems/desk`);
  await ph.waitForSelector(".tile");
  await tapSizes(ph, "desk (phone)");
  await noScrollX(ph, "desk (phone)");
  await ph.screenshot({ path: path.join(SHOTS, "desk-phone.png"), fullPage: true });
  await ph.click(".tile:has-text('Phone chargers')");
  await ph.waitForSelector(".sheet");
  await noScrollX(ph, "lend sheet (phone)");
  await ph.screenshot({ path: path.join(SHOTS, "lend-sheet-phone.png") });

  check(errors.length === 0, `no page errors or 5xx${errors.length ? ": " + errors.join(" | ") : ""}`);
  await browser.close();
  console.log(`\n${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(2);
});
