"use client";
import { useEffect, useRef, useState } from "react";
import { useSettings } from "@/lib/settings";
import { absoluteUrl, shareLink } from "@/lib/util/share";
import { haptic } from "@/lib/util/haptics";

/** how long "copied" stays on screen (ms) */
const SHOWN_MS = 2500;

/**
 * Share button of the Study screens (REFACTOR_PLAN 5-7, docs/17 G8): the share sheet on a touch screen, else the link
 * is copied. The message is a live region next to the button (not inside it), for both outcomes; when copying fails
 * the link is shown so it can be copied by hand.
 */
export function ShareButton({ href, title }: { href: string; title: string }) {
  const { t } = useSettings();
  // the message and the link belong to the position they were made for: a new position shows neither
  const [state, setState] = useState<{ href: string; msg: string; manual: string | null } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const msg = state?.href === href ? state.msg : "";
  const manual = state?.href === href ? state.manual : null;

  const share = async () => {
    haptic.tap();
    const url = absoluteUrl(href, location.origin);
    const touch = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
    const out = await shareLink({ url, title }, navigator, touch);
    clearTimeout(timer.current);
    if (out === "copied") {
      setState({ href, msg: t("share.copied"), manual: null });
      timer.current = setTimeout(() => setState(null), SHOWN_MS);
    } else if (out === "failed") setState({ href, msg: t("share.failed"), manual: url });
    else setState(null);
  };

  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
      <button
        type="button"
        data-testid="share-position"
        onClick={() => void share()}
        className="inline-flex min-h-tap shrink-0 items-center gap-1.5 rounded-full border border-line bg-surface px-3.5 text-sm font-bold text-muted"
      >
        <span aria-hidden>↗</span>
        {t("share.button")}
      </button>
      <span role="status" data-testid="share-status" className="text-xs text-muted">
        {msg}
      </span>
      {manual && (
        <input
          readOnly
          value={manual}
          aria-label={t("share.link")}
          data-testid="share-link"
          onFocus={(e) => e.currentTarget.select()}
          className="min-h-tap w-full min-w-0 rounded-control border border-line bg-surface-2 px-2 text-xs"
        />
      )}
    </span>
  );
}
