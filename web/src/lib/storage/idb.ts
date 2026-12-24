import { mergeMeta } from "./metaMerge";
import { attemptKey, currentPart, isCurrentAttempt, isCurrentHand, isCurrentSrs, isObsoleteMetaKey } from "./obsolete";
import type { SrsItem } from "../practice/srs";
import { transactions } from "./connection";
import { MemoryRepo } from "./memory";
import { writeEnded } from "./saving";
import { isDerivedMetaKey } from "./statsCache";
import type { Attempt, ExportBlob, Repo, SavedRange, SavedSolve, StoredHand } from "./types";

const DB_NAME = "tessera";
const DB_VERSION = 4;

/** deletes the rows of `store` that `obsolete` (given the value and the key) says to; runs inside the upgrade transaction */
function deleteWhere(store: IDBObjectStore, obsolete: (value: unknown, key: IDBValidKey) => boolean) {
  const req = store.openCursor();
  req.onsuccess = () => {
    const cur = req.result;
    if (!cur) return;
    if (obsolete(cur.value, cur.key)) cur.delete();
    cur.continue();
  };
}

/**
 * v4 (REFACTOR_PLAN step 1-4): records made before position keys are deleted, not converted — practice records,
 * spaced-repetition items and imported hands without a position key, and from `meta` the saved Study positions, their
 * deletion tombstones, the sync states and the prepared question lists (lib/storage/obsolete.ts). Saved ranges, saved
 * solves and the other `meta` keys are not touched. All of it happens in the upgrade transaction: when anything
 * fails, the transaction is aborted and the database stays at version 3 with everything in it.
 */
function dropOldRecords(tx: IDBTransaction) {
  deleteWhere(tx.objectStore("attempts"), (v) => !isCurrentAttempt(v));
  deleteWhere(tx.objectStore("srs"), (v) => !isCurrentSrs(v));
  deleteWhere(tx.objectStore("hands"), (v) => !isCurrentHand(v));
  deleteWhere(tx.objectStore("meta"), (_v, key) => isObsoleteMetaKey(key));
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = req.result;
      if (!db.objectStoreNames.contains("attempts")) {
        const s = db.createObjectStore("attempts", { keyPath: "id", autoIncrement: true });
        s.createIndex("ts", "ts");
      }
      if (!db.objectStoreNames.contains("srs")) db.createObjectStore("srs", { keyPath: "key" });
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta");
      // v2: custom solves + named ranges
      if (!db.objectStoreNames.contains("solves")) db.createObjectStore("solves", { keyPath: "id" });
      if (!db.objectStoreNames.contains("ranges")) db.createObjectStore("ranges", { keyPath: "id" });
      // v3: imported hand histories
      if (!db.objectStoreNames.contains("hands")) db.createObjectStore("hands", { keyPath: "id" });
      // v4: a database that already held data (version 1..3) loses its records in the old format; runs once
      if (e.oldVersion > 0 && e.oldVersion < 4 && req.transaction) dropOldRecords(req.transaction);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

const wrap = <T,>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

/** IndexedDB-backed repository (local-first storage). */
export class IdbRepo implements Repo {
  private transaction = transactions(open);
  /** a store to read from (writes go through `write`) */
  private async store(name: string) {
    return (await this.transaction(name, "readonly")).objectStore(name);
  }
  /**
   * One write transaction on `name`, done when it is committed. A request that succeeded is not yet a save: with a
   * full disk the transaction is aborted afterwards (`abort`, without an `error` event of any request).
   */
  private async write(name: string, change: (store: IDBObjectStore) => void): Promise<void> {
    try {
      const tx = await this.transaction(name, "readwrite");
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? new Error("the write was aborted"));
        change(tx.objectStore(name));
      });
    } catch (e) {
      writeEnded(false);
      throw e;
    }
    writeEnded(true);
  }
  async addAttempt(a: Attempt) {
    const { id: _ignore, ...rest } = a;
    await this.write("attempts", (s) => s.add(rest));
  }
  async allAttempts() {
    return wrap((await this.store("attempts")).getAll()) as Promise<Attempt[]>;
  }
  async attemptsSince(ts: number) {
    return wrap((await this.store("attempts")).index("ts").getAll(IDBKeyRange.lowerBound(ts))) as Promise<Attempt[]>;
  }
  async attemptsAfterId(id: number) {
    return wrap((await this.store("attempts")).getAll(IDBKeyRange.lowerBound(id, true))) as Promise<Attempt[]>;
  }
  async countAttempts() {
    return wrap((await this.store("attempts")).count());
  }
  async allSrs() {
    return wrap((await this.store("srs")).getAll()) as Promise<SrsItem[]>;
  }
  async putSrs(item: SrsItem) {
    await this.write("srs", (s) => s.put(item));
  }
  async getMeta<T>(key: string) {
    return (await wrap((await this.store("meta")).get(key))) as T | undefined;
  }
  async setMeta<T>(key: string, value: T) {
    await this.write("meta", (s) => s.put(value, key));
  }
  async exportAll(): Promise<ExportBlob> {
    const meta: Record<string, unknown> = {};
    const s = await this.store("meta");
    const keys = (await wrap(s.getAllKeys())) as string[];
    for (const k of keys) if (!isDerivedMetaKey(k)) meta[k] = await this.getMeta(k);
    return { app: "tessera", version: 1, exportedAt: Date.now(), attempts: await this.allAttempts(), srs: await this.allSrs(), meta, ranges: await this.listRanges(), hands: await this.listHands() };
  }
  async importAll(file: ExportBlob) {
    if (file?.app !== "tessera") throw new Error("not a Tessera export");
    const { blob: b, report } = currentPart(file);
    const have = new Set((await this.allAttempts()).map(attemptKey));
    for (const a of b.attempts) {
      if (have.has(attemptKey(a))) continue;
      have.add(attemptKey(a));
      await this.addAttempt(a);
    }
    const cur = new Map((await this.allSrs()).map((x) => [x.key, x]));
    for (const s of b.srs) if (!cur.has(s.key) || cur.get(s.key)!.updated < s.updated) await this.putSrs(s);
    // lists that grow on every device (the ICM drill log, saved positions) are merged, the rest is replaced
    for (const [k, v] of Object.entries(b.meta)) await this.setMeta(k, mergeMeta(k, await this.getMeta(k), v));
    for (const r of b.ranges ?? []) await this.putRange(r);
    await this.putHands(b.hands ?? []);
    return report;
  }
  async putSolve(s: SavedSolve) {
    await this.write("solves", (store) => store.put(s));
  }
  async listSolves() {
    const all = (await wrap((await this.store("solves")).getAll())) as SavedSolve[];
    return all.sort((a, b) => b.ts - a.ts);
  }
  async getSolve(id: string) {
    return (await wrap((await this.store("solves")).get(id))) as SavedSolve | undefined;
  }
  async deleteSolve(id: string) {
    await this.write("solves", (s) => s.delete(id));
  }
  async putRange(r: SavedRange) {
    await this.write("ranges", (s) => s.put(r));
  }
  async listRanges() {
    const all = (await wrap((await this.store("ranges")).getAll())) as SavedRange[];
    return all.sort((a, b) => b.ts - a.ts);
  }
  async deleteRange(id: string) {
    await this.write("ranges", (s) => s.delete(id));
  }
  async putHands(list: StoredHand[]) {
    if (!list.length) return;
    await this.write("hands", (s) => {
      for (const h of list) s.put(h);
    });
  }
  async listHands() {
    const all = (await wrap((await this.store("hands")).getAll())) as StoredHand[];
    return all.sort((a, b) => b.ts - a.ts);
  }
  async deleteHand(id: string) {
    await this.write("hands", (s) => s.delete(id));
  }
  async clearHands() {
    await this.write("hands", (s) => s.clear());
  }
  async clear() {
    for (const n of ["attempts", "srs", "meta", "solves", "ranges", "hands"]) await this.write(n, (s) => s.clear());
  }
}

let repo: Repo | null = null;
/** singleton repository; falls back to memory when IndexedDB is unavailable (private mode, SSR) */
export function getRepo(): Repo {
  if (repo) return repo;
  try {
    if (typeof indexedDB === "undefined") throw new Error("no idb");
    repo = new IdbRepo();
  } catch {
    repo = new MemoryRepo();
  }
  return repo;
}
