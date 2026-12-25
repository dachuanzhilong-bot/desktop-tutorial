"use client";
import type { ReactNode } from "react";
import { useSolutionStore } from "@/lib/solution/context";
import type { SolutionStore } from "@/lib/solution/loader";
import { LoadFailed } from "./LoadFailed";
import { GridSkeleton, Skeleton } from "./Skeleton";

/**
 * Renders children once the solution manifest is available (skeleton while loading, retry on error). While another
 * solution loads, the one before it stays, unless `chosen` asks for the selected one only.
 */
export function SolutionGate({ children, grid = true, chosen = false }: { children: (store: SolutionStore) => ReactNode; grid?: boolean; chosen?: boolean }) {
  const { store: last, chosen: selected, error, retry } = useSolutionStore();
  const store = chosen ? selected : last;
  if (store) return <>{children(store)}</>;
  if (error) return <LoadFailed reason={error} onRetry={retry} />;
  return (
    <div className="space-y-3" aria-busy="true">
      <Skeleton className="h-10 w-2/3" />
      {grid ? <GridSkeleton /> : <Skeleton className="h-40 w-full" />}
    </div>
  );
}
