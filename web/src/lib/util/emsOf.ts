import type { CSSProperties } from "react";

/** the characters that are not as wide as a digit */
const EMS: Record<string, number> = { ".": 0.4, ",": 0.4, ":": 0.4, "−": 0.85, "+": 0.85, "%": 1.05 };

/**
 * For `fit-number` (globals.css): how wide a number is, in its own letters. Rather too much than too little: a digit takes
 * 0.65em in Inter, which is drawn like an iPhone's font, and 0.70em in DejaVu Sans, the font of the CI's machines.
 */
export const emsOf = (text: string) => ({ "--ems": [...text].reduce((sum, c) => sum + (EMS[c] ?? 0.72), 0) }) as CSSProperties;
