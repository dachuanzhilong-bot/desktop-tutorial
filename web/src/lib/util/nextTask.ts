const MESSAGE = "tessera:next-task";

/**
 * Gives React a way to its next piece of work that lasts as long as the page.
 *
 * React works in slices and asks for the next one by a message on a MessageChannel it made when it was loaded. In WebKit
 * those messages go through the browser's network process. iOS ends that process while the app is in the background, and
 * every channel made before is dead (WebKit bug 327470: Safari 26.6; fixed in WebKit on 2026-10-31): nothing that was
 * loaded or saved is shown any more, and no link opens its page, until the app is loaded again. React uses
 * `setImmediate` instead where there is one; this one sends the message to the window itself, which stays in the page.
 * To be called before React is loaded (instrumentation-client.ts).
 */
export function installNextTask(w: Window): void {
  const page = w as Window & { setImmediate?: (task: () => void) => void };
  if (page.setImmediate) return;
  const due: (() => void)[] = [];
  w.addEventListener("message", (e) => {
    if (e.source !== w || e.data !== MESSAGE) return;
    e.stopImmediatePropagation();
    due.shift()?.();
  });
  page.setImmediate = (task) => {
    due.push(task);
    w.postMessage(MESSAGE, "/");
  };
}
