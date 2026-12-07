import type { Grade } from "@/lib/practice/grading";

/** the mark next to each grade's name, so the grade does not rest on its colour alone (docs/12) */
export const GRADE_GLYPH: Record<Grade, string> = { best: "★", correct: "✓", inaccurate: "△", mistake: "!", blunder: "✕" };
export const gradeColor = (g: Grade) => `var(--g-${g})`;
