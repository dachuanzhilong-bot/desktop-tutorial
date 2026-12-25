import { afterEach, describe, expect, it, vi } from "vitest";
import { IdbRepo } from "../storage/idb";
import { savingFails, watchSaving } from "../storage/saving";
import type { Attempt, SavedRange, SavedSolve, StoredHand } from "../storage/types";

/** what the writes gave to `put` */
const written: unknown[] = [];

/**
 * An IndexedDB write is only on the disk when its transaction completes: with a full disk the request succeeds and
 * the transaction is aborted afterwards. The repository must report that as a failure, not as a save (and not wait
 * for ever). This fake has just what a write uses: every request succeeds, then the transaction ends as told.
 */
function fakeIndexedDb(end: "complete" | "abort") {
  const db = {
    transaction() {
      const tx: Record<string, unknown> & { error: Error | null } = { error: null };
      const request = () => {
        const r: { result?: unknown; onsuccess?: () => void } = {};
        setTimeout(() => {
          r.onsuccess?.();
          setTimeout(() => {
            if (end === "abort") tx.error = new Error("QuotaExceededError");
            (tx[`on${end}`] as (() => void) | undefined)?.();
          });
        });
        return r;
      };
      const put = (value: unknown) => {
        written.push(value);
        return request();
      };
      tx.objectStore = () => ({ transaction: tx, add: request, put, delete: request, clear: request });
      return tx;
    },
  };
  return {
    open() {
      const req: { result: unknown; onsuccess?: () => void } = { result: db };
      setTimeout(() => req.onsuccess?.());
      return req;
    },
  };
}

const writes: [string, (r: IdbRepo) => Promise<unknown>][] = [
  ["addAttempt", (r) => r.addAttempt({ ts: 1 } as Attempt)],
  ["setMeta", (r) => r.setMeta("k", 1)],
  ["putSolve", (r) => r.putSolve({ id: "s" } as SavedSolve)],
  ["putRange", (r) => r.putRange({ id: "a" } as SavedRange)],
  ["deleteRange", (r) => r.deleteRange("a")],
  ["putHands", (r) => r.putHands([{ id: "h" } as StoredHand])],
  ["clear", (r) => r.clear()],
];

const outcome = (p: Promise<unknown>) =>
  Promise.race([p.then(() => "saved", (e: Error) => `failed: ${e.message}`), new Promise((r) => setTimeout(() => r("still waiting"), 500))]);

describe("IndexedDB writes report what the transaction did", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(writes)("%s fails when the transaction is aborted after its request succeeded", async (_name, write) => {
    vi.stubGlobal("indexedDB", fakeIndexedDb("abort"));
    expect(await outcome(write(new IdbRepo()))).toBe("failed: QuotaExceededError");
  });

  it.each(writes)("%s succeeds when the transaction completes", async (_name, write) => {
    vi.stubGlobal("indexedDB", fakeIndexedDb("complete"));
    expect(await outcome(write(new IdbRepo()))).toBe("saved");
  });

  it("each put stores the record it was given", async () => {
    vi.stubGlobal("indexedDB", fakeIndexedDb("complete"));
    const repo = new IdbRepo();
    written.length = 0;
    const [solve, range, hand] = [{ id: "s" } as SavedSolve, { id: "r" } as SavedRange, { id: "h" } as StoredHand];
    await repo.putSolve(solve);
    await repo.putRange(range);
    await repo.putHands([hand]);
    expect(written).toEqual([solve, range, hand]);
  });

  // the screens do not wait for their saves, so one place has to say it (components/SaveBanner.tsx)
  it("a failed write is told to the app, until one succeeds", async () => {
    const told: boolean[] = [];
    const stop = watchSaving(() => told.push(savingFails()));
    const save = (end: "complete" | "abort") => {
      vi.stubGlobal("indexedDB", fakeIndexedDb(end));
      return outcome(new IdbRepo().setMeta("k", 1));
    };
    await save("complete");
    expect(told).toEqual([]);
    await save("abort");
    await save("abort");
    expect(told).toEqual([true]);
    await save("complete");
    expect(told).toEqual([true, false]);
    stop();
    await save("abort");
    expect(told).toEqual([true, false]);
    await save("complete");
  });

  it("a database that does not open is told as well", async () => {
    vi.stubGlobal("indexedDB", { open: () => { throw new Error("SecurityError"); } });
    expect(await outcome(new IdbRepo().setMeta("k", 1))).toBe("failed: SecurityError");
    expect(savingFails()).toBe(true);
    vi.stubGlobal("indexedDB", fakeIndexedDb("complete"));
    await outcome(new IdbRepo().setMeta("k", 1));
    expect(savingFails()).toBe(false);
  });
});
