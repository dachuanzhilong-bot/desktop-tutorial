"use client";
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { newId } from "./id";

/**
 * A ref that always holds the latest value, for callbacks and timers that must not re-subscribe on every render.
 * The ref is updated after render (layout effect), never during it.
 */
export function useLatest<T>(value: T) {
  const ref = useRef(value);
  useLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}

// ---- current time, shared by all components and refreshed once a minute ----

let now = 0;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;

function subscribeNow(cb: () => void) {
  listeners.add(cb);
  if (!timer) {
    now = Date.now();
    timer = setInterval(() => {
      now = Date.now();
      listeners.forEach((l) => l());
    }, 60_000);
  }
  return () => {
    listeners.delete(cb);
    if (!listeners.size && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

/** "now" (epoch ms) for date-dependent views such as "today" and streaks: 0 while rendering the static HTML */
export function useNow(): number {
  return useSyncExternalStore(
    subscribeNow,
    () => (now ||= Date.now()),
    () => 0,
  );
}

// ---- location.hash as state ----

function subscribeHash(cb: () => void) {
  window.addEventListener("hashchange", cb);
  return () => window.removeEventListener("hashchange", cb);
}

/** the URL hash without "#" (deep links such as #d=40&n=12); "" while rendering the static HTML */
export function useHash(): string {
  return useSyncExternalStore(
    subscribeHash,
    () => location.hash.replace(/^#/, ""),
    () => "",
  );
}

/**
 * Puts another hash into the address of this entry of the history. The entry keeps the state Next gave it: Next takes a
 * write without one (`replaceState(null, …)`) for a navigation. It then dropped the one the user had just started (a tap
 * on another screen was lost when the data of a linked position arrived after it), and put the address there once more a
 * moment later, over one that had come in between.
 */
function replaceHash(hash: string, state: unknown = window.history.state) {
  try {
    window.history.replaceState(state, "", `${location.pathname}${hash}`);
  } catch {
    /* ignore */
  }
}

/** puts the position a screen shows ("#…", or "" for none) into the address, without a new entry in the history */
export function writeAddress(hash: string) {
  if (location.hash !== hash) replaceHash(hash);
}

/**
 * For a screen that keeps its position in the address: `open` gets the hash when the screen opens, and each time the
 * address is changed from outside (a pasted link, a bookmark, the back button).
 */
export function useAddress(open: (hash: string) => void) {
  const latest = useLatest(open);
  useEffect(() => {
    // An address followed within the screen makes an entry without Next's state: Next would not know it when the user
    // comes back to it from another screen, and show nothing. It gets the state this screen was opened with.
    const { state } = window.history;
    const followed = (e: HashChangeEvent) => {
      // read from the event: the screen may have written its own position over it in between
      const { hash } = new URL(e.newURL);
      replaceHash(hash, window.history.state ?? state);
      latest.current(hash);
    };
    latest.current(location.hash);
    window.addEventListener("hashchange", followed);
    return () => window.removeEventListener("hashchange", followed);
  }, [latest]);
}

/** a unique-enough id for a practice session, made on first use (not during render) */
export function sessionIdOf(ref: { current: string }, prefix: string): string {
  if (!ref.current) ref.current = newId(`${prefix}-`);
  return ref.current;
}
