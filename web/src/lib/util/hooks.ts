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

/** the address as the open screen knows it: the one it was opened with or told of last, or its own */
let known = "";

/**
 * Changes the address of the open screen, without a new entry in the history. The entry keeps the state Next gave it: Next
 * takes a write without one (`replaceState(null, …)`) for a navigation. It then dropped the one the user had just started
 * (a tap on another screen was lost when the data of a linked position arrived after it), and put the address there once
 * more a moment later, over one that had come in between.
 */
function replaceHash(hash: string) {
  try {
    window.history.replaceState(window.history.state, "", `${location.pathname}${hash}`);
  } catch {
    /* ignore */
  }
  known = location.hash;
}

/**
 * Puts the position a screen shows ("#…", or "" for none) into the address, but not over one that has just come in: the
 * browser changes the address first, and the screen hears of it (`hashchange`) a moment later.
 */
export function writeAddress(hash: string) {
  if (location.hash !== known) known = location.hash; // (left alone once: should nobody tell the screen, its next position goes there)
  else if (hash !== known) replaceHash(hash);
}

/**
 * For a screen that keeps its position in the address: `open` gets the hash when the screen opens, and each time the
 * address is changed from outside (a pasted link, a bookmark, the back button).
 */
export function useAddress(open: (hash: string) => void) {
  const latest = useLatest(open);
  useEffect(() => {
    const followed = (e: HashChangeEvent) => {
      const { hash } = new URL(e.newURL);
      replaceHash(hash); // Next may have written the one before over it in between; an empty "#" goes
      latest.current(hash);
    };
    known = location.hash;
    latest.current(known);
    window.addEventListener("hashchange", followed);
    return () => window.removeEventListener("hashchange", followed);
  }, [latest]);
}

/**
 * For the frame around every screen: an address followed within the open one (a pasted link, a bookmark) makes an entry of
 * the history that Next does not know. The back button from another screen changed the address, and that screen stayed.
 * The entry gets the state of its screen; one that was made before the app had started is opened by the browser.
 */
export function useKnownEntries(path: string) {
  useLayoutEffect(() => {
    const { state } = window.history;
    const { pathname } = location;
    const entered = () => {
      if (window.history.state) return;
      if (location.pathname === pathname) window.history.replaceState(state, "");
      else location.reload();
    };
    window.addEventListener("popstate", entered);
    return () => window.removeEventListener("popstate", entered);
  }, [path]);
}

/** a unique-enough id for a practice session, made on first use (not during render) */
export function sessionIdOf(ref: { current: string }, prefix: string): string {
  if (!ref.current) ref.current = newId(`${prefix}-`);
  return ref.current;
}
