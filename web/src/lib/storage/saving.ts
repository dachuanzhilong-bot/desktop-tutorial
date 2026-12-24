/**
 * Whether the last write to this device's database failed (a full disk, a browser that allows no storage). The screens
 * do not wait for their saves — in practice the next question is up while the answer is written — so a failure is told
 * in one place for all of them: components/SaveBanner.tsx.
 */
let failed = false;
const watchers = new Set<() => void>();

export const savingFails = () => failed;

/** `cb` runs whenever `savingFails()` changes; returns the function that ends it */
export function watchSaving(cb: () => void): () => void {
  watchers.add(cb);
  return () => void watchers.delete(cb);
}

/** what the storage says after every write */
export function writeEnded(ok: boolean) {
  if (failed === !ok) return;
  failed = !ok;
  for (const cb of watchers) cb();
}
