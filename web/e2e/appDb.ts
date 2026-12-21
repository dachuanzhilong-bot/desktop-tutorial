import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";

/**
 * Waits until the app has made its own database ("tessera"), before a test writes rows into it.
 *
 * The headings and buttons of the static export are in the HTML before the app's script runs, so seeing one does not
 * mean the app has opened the database. A test that opens "tessera" first makes an empty database at version 1: its
 * transaction then throws (no such store) and the app's upgrade to its own version waits for that connection. Once
 * the database is listed, an open without a version waits for the app's upgrade and gets the app's stores.
 */
export async function appDbReady(page: Page) {
  await expect
    .poll(() => page.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === "tessera")), {
      message: "the app opens its database",
    })
    .toBe(true);
}
