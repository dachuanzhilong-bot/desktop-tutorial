"use client";
import { ReactNode, useRef, useState } from "react";
import { useSettings } from "@/lib/settings";

/**
 * Deletes something the user made, which does not come back: it asks first, on a row of its own below (inside a
 * `flex-wrap`). The button stays where it is and takes the question back, so that a double tap deletes nothing.
 */
export function DeleteButton({ onDelete, className, label, children }: { onDelete: () => void; className: string; label?: string; children?: ReactNode }) {
  const { t } = useSettings();
  const [asking, setAsking] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const answer = "min-h-tap-lg whitespace-nowrap rounded-control border border-line px-3 text-sm font-semibold";
  return (
    <>
      <button ref={button} type="button" data-testid="delete" aria-label={label} aria-expanded={asking} onClick={() => setAsking(!asking)} className={className}>
        {children ?? t("saved.delete")}
      </button>
      {asking && (
        <span role="group" aria-label={t("saved.confirm")} className="flex basis-full flex-wrap items-center justify-end gap-2">
          <span className="whitespace-nowrap text-sm font-semibold">{t("saved.confirm")}</span>
          <button type="button" data-testid="delete-yes" onClick={onDelete} className={answer}>
            {t("saved.yes")}
          </button>
          <button
            type="button"
            onClick={() => {
              setAsking(false);
              button.current?.focus();
            }}
            className={answer}
          >
            {t("saved.no")}
          </button>
        </span>
      )}
    </>
  );
}
