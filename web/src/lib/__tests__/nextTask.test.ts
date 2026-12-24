import { describe, expect, it, vi } from "vitest";
import { installNextTask } from "../util/nextTask";

/** the parts of a window it uses; a posted message arrives later, as in a browser */
function fakeWindow() {
  const target = new EventTarget();
  const send = (data: unknown, source: unknown) => target.dispatchEvent(Object.assign(new Event("message"), { data, source }));
  const w = Object.assign(target, {
    postMessage: (data: unknown, origin: string) => {
      expect(origin).toBe("/"); // nobody but this page
      setTimeout(() => send(data, w));
    },
  });
  return { w: w as unknown as Window & { setImmediate?: (task: () => void) => void }, send };
}
const later = () => new Promise((r) => setTimeout(r, 5));

describe("setImmediate for React's scheduler", () => {
  it("runs what it is given later, once, in order", async () => {
    const { w } = fakeWindow();
    installNextTask(w);
    const ran: number[] = [];
    w.setImmediate!(() => ran.push(1));
    w.setImmediate!(() => {
      ran.push(2);
      w.setImmediate!(() => ran.push(3)); // React asks for its next slice from within a slice
    });
    expect(ran).toEqual([]);
    await later();
    await later();
    expect(ran).toEqual([1, 2, 3]);
  });

  it("goes on after a task that failed", async () => {
    const { w } = fakeWindow();
    installNextTask(w);
    const failed = vi.fn();
    process.once("uncaughtException", failed); // node reports what a listener throws as the browser does
    const ran = vi.fn();
    w.setImmediate!(() => {
      throw new Error("a task failed");
    });
    w.setImmediate!(ran);
    await later();
    expect(failed).toHaveBeenCalledOnce();
    expect(ran).toHaveBeenCalledOnce();
  });

  it("leaves other messages alone, and keeps its own from the page's other listeners", async () => {
    const { w, send } = fakeWindow();
    installNextTask(w);
    const heard: unknown[] = [];
    w.addEventListener("message", (e) => heard.push(e.data));
    const task = vi.fn();
    w.setImmediate!(task);
    send("hello", {});
    send({ some: "thing" }, w);
    expect(task).not.toHaveBeenCalled();
    await later();
    expect(task).toHaveBeenCalledOnce();
    expect(heard).toEqual(["hello", { some: "thing" }]);
  });

  it("keeps the browser's own, where there is one", () => {
    const { w } = fakeWindow();
    const own = () => {};
    w.setImmediate = own;
    installNextTask(w);
    expect(w.setImmediate).toBe(own);
  });
});
