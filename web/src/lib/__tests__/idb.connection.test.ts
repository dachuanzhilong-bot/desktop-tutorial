import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { idbRiverStore } from "../postflop/riverStore";
import { IdbRepo } from "../storage/idb";
import type { SavedRange } from "../storage/types";

/**
 * An open IndexedDB connection can be lost while the page lives on: iOS ends the process behind it when the app has
 * been in the background, and clearing the site's data closes it in every browser. The connection gets a `close` event
 * and every later `transaction()` throws InvalidStateError. The app must open the database again, or everything the
 * user does until the next reload is lost without a word.
 *
 * This fake keeps its records (as the disk does) and lets a test lose the connections.
 */
class FakeConnection extends EventTarget {
  onclose: ((e: Event) => void) | null = null;
  onversionchange: ((e: Event) => void) | null = null;
  closed = false;
  constructor(private disk: Map<string, Map<unknown, unknown>>) {
    super();
  }
  close() {
    this.closed = true;
  }
  tell(type: "close" | "versionchange") {
    const e = new Event(type);
    this.dispatchEvent(e);
    this[`on${type}`]?.(e);
  }
  transaction(name: string) {
    if (this.closed) throw new DOMException("The database connection is closing.", "InvalidStateError");
    if (name === "nowhere") throw new DOMException("no such store", "NotFoundError");
    const rows = this.disk.get(name) ?? new Map<unknown, unknown>();
    this.disk.set(name, rows);
    const tx: { oncomplete?: () => void; onabort?: () => void; error: null; objectStore?: () => unknown } = { error: null };
    const request = (result: () => unknown) => {
      const r: { result?: unknown; onsuccess?: () => void } = {};
      setTimeout(() => {
        r.result = result();
        r.onsuccess?.();
        setTimeout(() => tx.oncomplete?.());
      });
      return r;
    };
    tx.objectStore = () => ({
      put: (v: { id?: string; key?: string }) => request(() => rows.set(v.id ?? v.key, v)),
      get: (k: unknown) => request(() => rows.get(k)),
      getAll: () => request(() => [...rows.values()]),
      delete: (k: unknown) => request(() => rows.delete(k)),
    });
    return tx;
  }
}

let connections: FakeConnection[];
/** the next `open` calls fail */
let failing: number;

beforeEach(() => {
  connections = [];
  failing = 0;
  const disk = new Map<string, Map<unknown, unknown>>();
  vi.stubGlobal("indexedDB", {
    open() {
      const req: { result?: unknown; error?: unknown; onsuccess?: () => void; onerror?: () => void } = {};
      setTimeout(() => {
        if (failing > 0) {
          failing--;
          req.error = new DOMException("Connection to Indexed Database server lost. Refresh the page to try again", "UnknownError");
          req.onerror?.();
          return;
        }
        const c = new FakeConnection(disk);
        connections.push(c);
        req.result = c;
        req.onsuccess?.();
      });
      return req;
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

const river = new Uint8Array([0x54, 0x53, 0x50, 0x31, 9]);
const databases = [
  {
    name: "the user's records",
    make: () => {
      const repo = new IdbRepo();
      return { save: (id: string) => repo.putRange({ id, ts: 1 } as SavedRange), saved: async () => (await repo.listRanges()).map((r) => r.id) };
    },
  },
  {
    name: "the solved rivers",
    make: () => {
      const store = idbRiverStore()!;
      return { save: (id: string) => store.put(id, river), saved: async () => ((await store.get("a")) ? ["a"] : []) };
    },
  },
];

describe.each(databases)("a lost connection to $name", ({ make }) => {
  it("is opened again when the browser said it closed", async () => {
    const db = make();
    await db.saved();
    connections[0].close();
    connections[0].tell("close");
    await db.save("a");
    expect(await db.saved()).toEqual(["a"]);
    expect(connections).toHaveLength(2);
  });

  it("is opened again when the browser has not said so yet: a write", async () => {
    const db = make();
    await db.saved();
    connections[0].close();
    await db.save("a");
    expect(await db.saved()).toEqual(["a"]);
    expect(connections).toHaveLength(2);
  });

  it("is opened again when the browser has not said so yet: a read", async () => {
    const db = make();
    await db.save("a");
    connections[0].close();
    expect(await db.saved()).toEqual(["a"]);
    expect(connections).toHaveLength(2);
  });

  it("a late `close` of the old connection does not drop the new one", async () => {
    const db = make();
    await db.save("a");
    connections[0].close();
    await db.saved();
    connections[0].tell("close");
    await db.saved();
    expect(connections).toHaveLength(2);
  });

  it("opening it failed: the call fails, the next one tries again", async () => {
    failing = 1;
    const db = make();
    await expect(db.save("a")).rejects.toThrow("server lost");
    await db.save("a");
    expect(await db.saved()).toEqual(["a"]);
  });

  it("several calls at once open it once", async () => {
    const db = make();
    await db.save("a");
    connections[0].close();
    await Promise.all([db.saved(), db.saved(), db.save("a")]);
    expect(connections).toHaveLength(2);
  });

  it("lets a newer version of the app in another tab upgrade the database: it does not hold it open", async () => {
    const db = make();
    await db.saved();
    connections[0].tell("versionchange");
    expect(connections[0].closed).toBe(true);
  });
});
