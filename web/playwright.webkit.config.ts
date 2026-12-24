import { defineConfig, devices } from "@playwright/test";
import base from "./playwright.config";

/**
 * The same tests on WebKit, the engine of every browser on an iPhone: `npm run e2e:webkit` (needs
 * `npx playwright install webkit`; CI runs it as a job of its own). The Chromium runs keep the phone and the desktop size.
 *
 * Playwright's WebKit for Linux loses its network process now and then, and with it everything the test had saved
 * (cookies, databases, caches): 3 times in 632 pages opened, 4 in 2,390 under a service worker (2026-12-24; its HTTP
 * library is not the iPhone's). So a failed test is run again, in a new browser; the summary lists it as flaky. What
 * the app does when an iPhone ends that process is tested on purpose: e2e/lost-process.spec.ts.
 *
 * The tests of the service worker (tagged @sw) are a project of their own. The others run without the worker, so that
 * the answers a test fakes (`route`) reach the page.
 */
const iPhone = devices["iPhone 15"];

export default defineConfig({
  ...base,
  retries: 2,
  // in CI, the tests that needed another try are written on the run's page
  reporter: process.env.CI ? [["list"], ["github"]] : [["list"]],
  projects: [
    { name: "webkit", use: { ...iPhone, serviceWorkers: "block" }, grepInvert: /@sw/ },
    { name: "webkit-sw", use: iPhone, grep: /@sw/ },
  ],
});
