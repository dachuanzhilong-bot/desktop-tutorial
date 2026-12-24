import { expect } from "@playwright/test";
import type { Locator } from "@playwright/test";

/**
 * Waits until React runs a field. The static export shows it in its HTML before the app's script has started, and what a
 * test types in that moment is gone when the script takes over (seen on WebKit on a busy CI machine).
 */
export const hydrated = (field: Locator) =>
  expect.poll(() => field.evaluate((e) => Object.keys(e).some((k) => k.startsWith("__reactProps$"))), { message: "the app runs the field" }).toBe(true);
