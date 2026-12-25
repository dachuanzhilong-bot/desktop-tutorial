import type { CSSProperties } from "react";

/** for `fit-number` (globals.css): how wide a number is, in its own letters (one takes about 0.6em) */
export const emsOf = (text: string) => ({ "--ems": text.length * 0.6 }) as CSSProperties;
