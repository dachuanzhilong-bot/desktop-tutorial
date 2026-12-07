"use client";
import { useCallback, useEffect, useState } from "react";
import { newId } from "../util/id";
import { getRepo } from "./idb";
import { addPreset, readPresets, removePreset } from "./presets";
import type { PracticePreset } from "./presets";

/** the saved practice setups (null while they load), with saving and deleting (REFACTOR_PLAN 5-7) */
export function usePresets() {
  const [list, setList] = useState<PracticePreset[] | null>(null);
  useEffect(() => {
    let alive = true;
    readPresets(getRepo())
      .then((l) => alive && setList(l))
      .catch(() => alive && setList([]));
    return () => {
      alive = false;
    };
  }, []);
  /** a new setup: its id and save time are given here, as the bookmarks do (useBookmarks.ts) */
  const save = useCallback(async (p: Pick<PracticePreset, "name" | "solution" | "start">) => {
    const now = Date.now();
    setList(await addPreset(getRepo(), { id: newId("preset-"), created: now, ts: now, ...p }));
  }, []);
  const remove = useCallback(async (id: string) => setList(await removePreset(getRepo(), id)), []);
  return { list, save, remove };
}
