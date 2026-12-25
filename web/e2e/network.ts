import type { BrowserContext, Page } from "@playwright/test";

/**
 * The network of a test's browser, as its service worker sees it. Playwright switches the network off, or answers a
 * request itself (`route`), for a service worker on Chromium only (https://playwright.dev/docs/service-workers): on
 * WebKit a page under the worker does not open at all once Playwright has set it offline, and the worker's requests go
 * past every route. There, the test server does it (scripts/serve-static.mjs, `hook`), by a cookie of this browser.
 */
const ask = (context: BrowserContext, name: string, value: string) => context.addCookies([{ name: `tessera-e2e-${name}`, value, url: "http://localhost:3100" }]);

/** no network at all, or the network back */
export async function setOffline(context: BrowserContext, offline: boolean) {
  if (context.browser()?.browserType().name() === "webkit") await ask(context, "net", offline ? "off" : "on");
  else await context.setOffline(offline);
}

/** the network fails for the index files of the solutions only */
export const cutIndexFiles = (context: BrowserContext) => ask(context, "net", "noindex");

/** the network fails for the app's scripts and styles only */
export const cutScripts = (context: BrowserContext) => ask(context, "net", "nostatic");

/** from the next request on, the server has a newer deploy of the service worker, called `name` */
export const newDeploy = (context: BrowserContext, name: string) => ask(context, "sw", name);

/** the first flop of srp-btn-bb is the small one the solver's test `v3_e2e_fixture_for_the_web_tests` writes (3 turn cards) */
export const smallFlop = (context: BrowserContext) => ask(context, "flop", "small");

/**
 * The script of the next Web Worker the page starts does not arrive (a connection that fails for a moment); those of the
 * ones after it do. Such a worker reports an error once and answers nothing from then on. For pages without the service
 * worker (`serviceWorkers: "block"`), which has these scripts.
 */
export const failNextWorker = (page: Page) => page.route(/turbopack-worker/, (route) => route.abort(), { times: 1 });

/** WebKit reports a load that failed as an error of the page as well, whatever the page does about it */
export const reportsFailedLoad = (text: string) => /^(Fetch API cannot load|FetchEvent\.respondWith received an error|Response served by service worker is an error)/.test(text);

/** what goes wrong in the scripts of a page: a list that grows while the test goes on */
export function exceptionsOf(page: Page): string[] {
  const found: string[] = [];
  page.on("pageerror", (e) => {
    if (!reportsFailedLoad(String(e))) found.push(String(e));
  });
  return found;
}
