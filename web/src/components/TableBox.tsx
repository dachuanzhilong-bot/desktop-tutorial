"use client";
import type { ReactNode } from "react";
import { useScrollRow } from "./useScrollRow";

/** The box of a table that may be wider than it (large text, a small phone): it scrolls, and fades out where there is more. */
export function TableBox({ children, className = "" }: { children: ReactNode; className?: string }) {
  const box = useScrollRow<HTMLDivElement>(null);
  return (
    <div ref={box} className={`row-fade overflow-x-auto [--fade:1.25rem] ${className}`}>
      {children}
    </div>
  );
}
