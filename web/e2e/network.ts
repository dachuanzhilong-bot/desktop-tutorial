import type { BrowserContext } from "@playwright/test";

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

/** WebKit reports a load that failed as an error of the page as well, whatever the page does about it */
export const reportsFailedLoad = (text: string) => /^(Fetch API cannot load|FetchEvent\.respondWith received an error|Response served by service worker is an error)/.test(text);
