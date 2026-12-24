/**
 * Transactions on a database that is opened at the first use, and opened again when its connection is lost.
 *
 * A page can lose its connection while it lives on: iOS ends the process behind IndexedDB when the app has been in the
 * background for a while, and clearing the site's data closes it in every browser. The connection gets a `close` event
 * and from then on every `transaction()` throws InvalidStateError. Kept as it was, it would lose everything the user
 * does until the next reload. An `open` that failed is not kept either: the next call tries again.
 */
export function transactions(open: () => Promise<IDBDatabase>): (store: string, mode: IDBTransactionMode) => Promise<IDBTransaction> {
  let current: Promise<IDBDatabase> | null = null;

  const connect = () => {
    if (current) return current;
    const opening = open();
    const forget = () => {
      if (current === opening) current = null;
    };
    opening.then((db) => {
      db.onclose = forget;
      // another tab runs a newer version of the app, which wants to upgrade the database: it has to wait for as long as
      // this connection is open. (Needed one version ahead: the tab that must let go is the one with the older code.)
      db.onversionchange = () => {
        db.close();
        forget();
      };
    }, forget);
    return (current = opening);
  };

  return async (store, mode) => {
    const opening = connect();
    const db = await opening;
    try {
      return db.transaction(store, mode);
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "InvalidStateError")) throw e;
      // lost, and the `close` event has not come yet
      if (current === opening) current = null;
      return (await connect()).transaction(store, mode);
    }
  };
}
