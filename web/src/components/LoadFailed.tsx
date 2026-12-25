"use client";
import { useSettings } from "@/lib/settings";

/** in the place of what could not be loaded: the reason, and a button to try again */
export function LoadFailed({ reason, onRetry }: { reason: string; onRetry: () => void }) {
  const { t } = useSettings();
  return (
    <div role="alert" className="rounded-card border border-line bg-surface p-5">
      <p className="font-bold">{t("common.error")}</p>
      <p className="mt-1 text-sm text-muted">{reason}</p>
      <button type="button" onClick={onRetry} className="mt-3 min-h-tap rounded-control bg-accent px-4 font-bold text-accent-ink">
        {t("common.retry")}
      </button>
    </div>
  );
}
