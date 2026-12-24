"use client";
import { useSyncExternalStore } from "react";
import { useT } from "@/lib/settings";
import { savingFails, watchSaving } from "@/lib/storage/saving";

/** Told on every screen while the last save on this device failed: what the user does would be gone without a word. */
export function SaveBanner() {
  const t = useT();
  const failed = useSyncExternalStore(watchSaving, savingFails, () => false);
  if (!failed) return null;
  return (
    <p role="alert" data-testid="save-banner" className="mb-3 rounded-control border border-line bg-surface px-3 py-2 text-sm">
      <span aria-hidden className="mr-1.5 inline-block h-2 w-2 rounded-full bg-[color:var(--g-blunder)] align-middle" />
      {t("save.failed")}
    </p>
  );
}
