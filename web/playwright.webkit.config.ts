import { defineConfig, devices } from "@playwright/test";
import base from "./playwright.config";

/**
 * The same tests on WebKit, the engine of every browser on an iPhone: `npm run e2e:webkit` (needs
 * `npx playwright install webkit`; CI runs it as a job of its own). The Chromium runs keep the phone and the desktop size.
 */
export default defineConfig({
  ...base,
  projects: [{ name: "webkit", use: { ...devices["iPhone 15"] } }],
});
