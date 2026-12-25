import type { Page } from "@playwright/test";

/**
 * The same hands and questions in every run (the app draws them with `cryptoRandom`, lib/util/rng.ts): a test that needs
 * a rare one finds it at the same place every time, and does not fail one day in twenty for want of luck.
 */
export const sameDeals = (page: Page) =>
  page.addInitScript(() => {
    let a = 1;
    const draw = () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), a | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return (t ^ (t >>> 14)) >>> 0;
    };
    crypto.getRandomValues = <T extends ArrayBufferView | null>(out: T): T => {
      if (out instanceof Uint32Array || out instanceof Uint8Array) for (let i = 0; i < out.length; i++) out[i] = draw();
      return out;
    };
  });
