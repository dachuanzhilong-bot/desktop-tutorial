/**
 * Sharing a position (REFACTOR_PLAN 5-7, docs/17 G8): the share sheet where the device has one and the user is on a
 * touch screen, else the link goes to the clipboard. Nothing is sent anywhere by the app itself.
 */
import { withBase } from "./base";

export type ShareOutcome = "shared" | "copied" | "cancelled" | "failed";

/** the parts of `navigator` this uses (a fake one in tests) */
export interface ShareNavigator {
  share?: (data: ShareData) => Promise<void>;
  canShare?: (data: ShareData) => boolean;
  clipboard?: { writeText: (text: string) => Promise<void> };
}

/** the full address of an app path ("/study/#d=100&p=…") on this host, base path included */
export function absoluteUrl(href: string, origin: string): string {
  return new URL(withBase(href), origin).href;
}

/**
 * Shares `data.url`: with the share sheet when `preferSheet` (a touch screen) and the browser can share it; when the
 * sheet fails for another reason than the user closing it, or there is none, the link is copied.
 */
export async function shareLink(data: { url: string; title: string }, nav: ShareNavigator, preferSheet: boolean): Promise<ShareOutcome> {
  const payload: ShareData = { url: data.url, title: data.title };
  if (preferSheet && nav.share && (!nav.canShare || nav.canShare(payload))) {
    try {
      await nav.share(payload);
      return "shared";
    } catch (e) {
      // the user closed the sheet: nothing more to do
      if (e instanceof Error && e.name === "AbortError") return "cancelled";
    }
  }
  if (!nav.clipboard) return "failed";
  try {
    await nav.clipboard.writeText(data.url);
    return "copied";
  } catch {
    return "failed";
  }
}

export type FileShareOutcome = "shared" | "cancelled" | "download";

/**
 * Shares a file (the chart picture, docs/17 G20) with the share sheet when `preferSheet` (a touch screen) and the
 * browser says it can share files; otherwise – or when the sheet fails for another reason than the user closing it –
 * the caller downloads it.
 */
export async function shareFile(file: File, title: string, nav: ShareNavigator, preferSheet: boolean): Promise<FileShareOutcome> {
  const payload: ShareData = { files: [file], title };
  if (preferSheet && nav.share && nav.canShare?.(payload)) {
    try {
      await nav.share(payload);
      return "shared";
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") return "cancelled";
    }
  }
  return "download";
}
