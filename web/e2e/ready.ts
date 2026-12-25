import type { Page } from "@playwright/test";

/**
 * Waits until the app runs the page. The static export shows a field in its HTML before the app's script has started, and
 * what a test types in that moment is gone when the script takes over (seen on WebKit on a busy CI machine).
 */
export const hydrated = (page: Page) => page.locator("main[data-ready=true]").waitFor();

/** The page's clock shows noon of this day: an answer of 23:59 is not counted at 0:00 as one of "today". Its timers go on. */
export const atNoon = (page: Page) => page.clock.setFixedTime(new Date().setHours(12, 0, 0, 0));
