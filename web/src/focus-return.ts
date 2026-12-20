// The row an Undo brings back takes focus as it comes (its Undo line goes, so focus would be lost).
// Only for a while: a restore that never brings it back must not hand focus to that row some later day.
// Counted on the page's monotonic clock: a wall clock that steps (a time sync) moves neither end.
let returning: { id: string; until: number } | null = null
export function focusWhenBack(id: string) {
  returning = { id, until: performance.now() + 10_000 }
}

// Whether the row `id` takes focus as it comes back now (once: the wish is used up either way).
export function takeReturn(id: string) {
  if (returning?.id !== id) return false
  const due = performance.now() <= returning.until
  returning = null
  return due
}
