"use client";
import { useCallback, useEffect, useState } from "react";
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
  const save = useCallback(async (p: PracticePreset) => setList(await addPreset(getRepo(), p)), []);
  const remove = useCallback(async (id: string) => setList(await removePreset(getRepo(), id)), []);
  return { list, save, remove };
}
