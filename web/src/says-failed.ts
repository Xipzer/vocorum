/** A container in this colour says that something failed: it is drawn as the chat's own red row (error-row.css). */
export function saysFailed(accent: number | null | undefined): boolean {
  if (accent == null) return false
  const r = (accent >> 16) & 255, g = (accent >> 8) & 255, b = accent & 255
  return r > 120 && r - Math.max(g, b) > 90 && Math.abs(g - b) < 45
}
