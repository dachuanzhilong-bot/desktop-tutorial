// Taps at random on every screen, over a slow connection, and writes down what breaks (REFACTOR_PLAN 6-5).
//   npm run build && npm run monkey -- [seconds] [seed] [failing % of the requests for data and workers] [chromium|webkit]
//
// The tests in e2e/ do what somebody thought of; this does what nobody did. It found two crashes (Practice, Study) that all
// of them had missed (2026-12-24). It is not part of CI: what it meets depends on the speed of the machine. A fault is
// something to reproduce in a test of its own.
//
// A walk is a new visitor (screen size, theme, language, animations) whose data files come up to 2.5 s late, and 60 steps: a
// tap, a key, another address, back, reload. It ends at the first fault: an exception, a console error, the error screen,
// "NaN" or "undefined" among the texts, something that is still loading 11 s after the last step, or an address that opens
// another position than the one on the screen. The steps that led there and a picture (test-results/monkey/) are written out.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { chromium, webkit } from "@playwright/test";

const [seconds = "180", seed = "1", failing = "0", engine = "chromium"] = process.argv.slice(2);
const PORT = 3170;
const WALKERS = 8;
const STEPS = 60;
const PICTURES = "test-results/monkey";

const ADDRESSES = [
  ..."/ /study/ /study/postflop/ /study/report/ /study/saved/ /learn/ /practice/ /analyze/ /solve/ /icm/ /equity/ /odds/ /builder/ /stats/ /settings/ /glossary/ /roadmap/".split(" "),
  // the screens with the most to load and to change, more often
  ..."/practice/ /practice/ /study/ /study/postflop/ /practice/#seat=3&spot=vs3bet /practice/#mode=postSpot&scenario=srp-btn-bb /practice/#mode=post /study/#d=40&t=9&p=F /study/#d=30&g=mtt&t=9&p=F-F".split(" "),
];
// the screens that keep a position or a lesson in their address (REFACTOR_PLAN 6-9): every other walk stays around them,
// goes to another address or back more often, and is shorter
const POSITIONS = "/study/ /study/#d=100&p=F /study/#d=100&p=F-F /study/#d=40&t=9&p=F-F /study/#d=30&g=mtt&t=9&p=F-F /study/postflop/ /study/postflop/#s=srp-btn-bb&p=As7d2c@X /study/postflop/#s=srp-btn-bb&p=QsJd6s@X /study/postflop/#s=3bp-btn-bb&p=QsJd6s@root /learn/ /learn/#potodds".split(" ");
const SCREENS = [[375, 553], [393, 659], [360, 668], [852, 393], [1180, 800]];
const KEYS = ["f", "c", "r", "a", "1", "2", "3", "e", "Enter", "Escape", "ArrowLeft", "ArrowRight"];
const HANDS = [...readFileSync("src/lib/__tests__/fixtures/hands.ts", "utf8").matchAll(/export const H_\w+ = `([^`]+)`/g)].map((m) => m[1]);
const TEXTS = ["", "0", "1", "12", "-3", "99999", "abc", "AsKd", "7c7d2h", "AA,KK,AKs", "22+,A2s+,KTo+"];

/**
 * Runs in the page: does one thing with a control chosen by the random numbers `x`, and says what. First a kind of control
 * (tables, depths, actions, flops, ...), then one of that kind: the few buttons that change a screen are tapped as often
 * as the many that only choose something on it.
 */
function useControl({ x, texts, hands }) {
  const usable = [...document.querySelectorAll('button, a[href^="/"], [role=tab], [role=radio], [role=checkbox], summary, select, textarea, input:not([type=file]), .cell')].filter((e) => {
    const r = e.getBoundingClientRect();
    return r.width > 1 && r.height > 1 && !e.disabled && e.checkVisibility() && r.top < innerHeight * 2.5 && r.bottom > -200;
  });
  const kinds = new Map();
  for (const e of usable) {
    const kind = e.closest("nav[aria-label=Primary]") ? "menu" : (e.dataset.testid ?? (e.classList.contains("cell") ? "cell" : (e.getAttribute("role") ?? e.tagName))).replace(/-[^-]*$/, "");
    kinds.set(kind, [...(kinds.get(kind) ?? []), e]);
  }
  if (x[0] > 0.05 && kinds.size > 1) kinds.delete("menu");
  if (!kinds.size) return "(nothing to tap)";
  const of = [...kinds.values()][Math.floor(x[1] * kinds.size)];
  const e = of[Math.floor(x[3] * of.length)];
  const name = `${e.dataset.testid ?? ""} ${(e.getAttribute("aria-label") ?? e.textContent).trim().slice(0, 30)}`.trim();
  const enter = (value) => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), "value").set.call(e, value);
    for (const type of ["input", "change"]) e.dispatchEvent(new Event(type, { bubbles: true }));
    return `enter ${name}: ${value.split("\n")[0].slice(0, 40)}`;
  };
  const any = (list) => list[Math.floor(x[2] * list.length)];
  if (e.tagName === "SELECT") return e.options.length ? enter(any([...e.options]).value) : `(empty) ${name}`;
  if (e.tagName === "TEXTAREA") return enter(any([...texts, ...hands]));
  if (e.type === "range") return enter(String(Math.round(Number(e.min || 0) + x[2] * (Number(e.max || 100) - Number(e.min || 0)))));
  if (e.tagName === "INPUT" && !["checkbox", "radio"].includes(e.type)) return enter(any(texts));
  e.scrollIntoView({ block: "center" });
  const r = e.getBoundingClientRect();
  const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  if (top && !e.contains(top) && !top.contains(e)) return `(covered) ${name}`;
  for (const type of ["pointerdown", "pointerup"]) e.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, isPrimary: true }));
  e.click();
  return `tap ${name}`;
}

const wrongText = () => document.body.innerText.match(/.{0,30}(NaN|undefined|\[object|Infinity|問題が起きました|Something went wrong).{0,30}/)?.[0];
const stillLoading = () => [...document.querySelectorAll("[aria-busy=true], [data-phase=loading]")].find((e) => e.checkVisibility())?.outerHTML.slice(0, 160);
/** runs in the page: the position or the lesson it shows, where the address holds it */
const position = () => {
  const shows = {
    "/study/": "[data-testid=study-sub], [data-testid=study-pot]",
    "/study/postflop/": "[data-testid^=scenario-][aria-pressed=true], [data-testid^=flop-][aria-selected=true], [data-testid=pf-actor]",
    "/learn/": "[data-testid=lesson] h2",
  }[location.pathname];
  if (!shows || location.hash.length < 2 || document.querySelector("main [role=alert]")) return ""; // (or a file did not arrive)
  return [...document.querySelectorAll(shows)].map((e) => e.textContent).join(" | ");
};
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

const server = spawn("node", ["scripts/serve-static.mjs", String(PORT)], { stdio: "ignore" });
await pause(1000);
const browser = await { chromium, webkit }[engine].launch();
const end = Date.now() + Number(seconds) * 1000;
const found = new Map();
let walks = 0;
let steps = 0;
let addresses = 0;
mkdirSync(PICTURES, { recursive: true });

async function walk(random) {
  const any = (list) => list[Math.floor(random() * list.length)];
  const [width, height] = any(SCREENS);
  const late = any([0, 300, 1200, 2500]);
  const [places, length, moves] = any([[ADDRESSES, STEPS, 0.03], [POSITIONS, 15, 0.12]]);
  const settings = { onboarded: true, theme: any(["dark", "light"]), lang: any(["ja", "ja", "en"]) };
  const context = await browser.newContext({ viewport: { width, height }, serviceWorkers: "block", locale: "ja-JP", reducedMotion: any(["reduce", "no-preference"]) });
  await context.addInitScript((s) => {
    if (location.protocol === "http:" && !localStorage.getItem("tessera.settings.v1")) localStorage.setItem("tessera.settings.v1", s);
  }, JSON.stringify(settings));
  let onTheWay = 0;
  let failures = Number(failing);
  await context.route(/\/(solutions|postflop|wasm|data)\/.*\.(gz|json|wasm|bin)|turbopack-worker/, async (route) => {
    onTheWay++;
    await pause(late * random());
    await (random() * 100 < failures ? route.abort() : route.continue()).catch(() => {}); // (the page may be gone)
    onTheWay--;
  });
  const page = await context.newPage();
  const log = [`${width} x ${height}, ${settings.lang}, ${settings.theme}, data up to ${late} ms late`];
  let fault;
  // (not: a request cut off by the next address, and the ones that fail on purpose. WebKit calls them exceptions, and
  // reports the message of lib/util/nextTask.ts that a page left behind)
  const note = (what, text) => {
    if (!/Failed to load resource|net::ERR|Failed to fetch RSC payload|due to access control checks|NetworkError: Load failed|Unable to post message/.test(text)) fault ??= `${what}: ${text}`;
  };
  // what did not arrive, among the steps (not what the next address cut off)
  page.on("requestfailed", (q) => {
    const why = q.failure()?.errorText ?? "";
    if (!/ERR_ABORTED|cancelled/i.test(why)) log.push(`  (${new URL(q.url()).pathname.split("/").slice(-2).join("/")} did not arrive: ${why})`);
  });
  page.on("pageerror", (e) => note("exception", `${e} | ${(e.stack ?? "").split("\n").slice(0, 3).join(" | ")}`));
  page.on("console", (m) => m.type() === "error" && note("console", m.text().slice(0, 400)));
  page.on("dialog", (d) => (random() < 0.5 ? d.accept("x") : d.dismiss()).catch(() => {}));
  const open = async (address) => {
    log.push(`open ${address}`);
    await page.goto(`http://localhost:${PORT}${address}`).catch(() => {});
  };

  await open(any(places));
  for (let i = 0; i < length && !fault && Date.now() < end; i++) {
    steps++;
    const r = random();
    if (r < moves) await open(any(places));
    else if (r < 2 * moves) {
      log.push("back");
      await page.goBack({ timeout: 1500 }).catch(() => {});
      if (page.url() === "about:blank") await page.goForward().catch(() => {});
    } else if (r < 2 * moves + 0.015) {
      log.push("reload");
      await page.reload().catch(() => {});
    } else if (r < 2 * moves + 0.07) {
      const key = any(KEYS);
      log.push(`key ${key}`);
      await page.keyboard.press(key).catch(() => {});
    } else log.push(await page.evaluate(useControl, { x: [random(), random(), random(), random()], texts: TEXTS, hands: HANDS }).catch(() => "(the page moved on)"));
    await pause(random() < 0.5 ? 0 : random() * 700);
    const text = await page.evaluate(wrongText).catch(() => undefined);
    if (text) fault ??= `on the screen: ${text}`;
  }
  // what was loading has to come to an end: the screen, or the reason why there is none
  if (!fault) {
    await pause(late + 1000);
    if (await page.evaluate(stillLoading).catch(() => undefined)) {
      await pause(10_000 - late);
      const loading = await page.evaluate(stillLoading).catch(() => undefined);
      if (loading) fault = `still loading: ${loading}`;
    }
  }
  // the address has to open what the screen shows, once nothing is on its way any more
  const settled = async (p) => {
    let now;
    for (let i = 0, same = 0; i < 60 && same < 6; i++) {
      await pause(250);
      const last = now;
      now = await p.evaluate(position).catch(() => undefined);
      same = now === last && !onTheWay ? same + 1 : 0;
    }
    return now;
  };
  const shown = fault ? "" : await settled(page);
  if (shown) {
    addresses++;
    failures = 0; // (a file that does not arrive is no fault of the address)
    const other = await context.newPage();
    await other.goto(page.url()).catch(() => {});
    const opened = await settled(other);
    if (opened !== shown) fault = `the address opens another position: ${opened}, not ${shown}`;
  }
  if (fault) {
    const kind = fault.replace(/http\S+/g, "").replace(/\d+/g, "N").slice(0, 120);
    found.set(kind, (found.get(kind) ?? 0) + 1);
    if (found.get(kind) <= 3) {
      const picture = `${PICTURES}/${seed}-${steps}.png`;
      await page.screenshot({ path: picture }).catch(() => {});
      console.log(`\n### ${fault}\n  at ${page.url().replace(/^http:\/\/[^/]+/, "")}, ${picture}\n  ${log.slice(-16).join("\n  ")}`);
    }
  }
  await context.close().catch(() => {});
}

await Promise.all(
  Array.from({ length: WALKERS }, async (_, w) => {
    // the same numbers for the same seed (what happens still depends on the time each answer takes)
    let s = (Number(seed) * 7919 + w * 104729) >>> 0;
    const random = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32;
    while (Date.now() < end) {
      walks++;
      await walk(random);
    }
  }),
);
console.log(`\n${walks} walks, ${steps} steps, ${addresses} addresses opened again, ${found.size} kinds of faults`);
for (const [kind, n] of found) console.log(`${String(n).padStart(4)}  ${kind}`);
await browser.close();
server.kill();
process.exit(found.size ? 1 : 0);
