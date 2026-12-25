"use client";
import { useT } from "@/lib/settings";

/** above a result whose inputs were changed after it: it still is the result of the inputs before */
export function ResultOfBefore() {
  const t = useT();
  return (
    <p role="status" data-testid="result-of-before" className="mt-2 rounded-control bg-surface-2 px-3 py-2 text-sm font-semibold">
      {t("solve.ofBefore")}
    </p>
  );
}
