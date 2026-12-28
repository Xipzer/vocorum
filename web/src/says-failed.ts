import { plain } from './text.ts'

/** A container in this colour says that something failed: it is drawn as the chat's own red row (error-row.css). */
export function saysFailed(accent: number | null | undefined): boolean {
  if (accent == null) return false
  const r = (accent >> 16) & 255, g = (accent >> 8) & 255, b = accent & 255
  return r > 120 && r - Math.max(g, b) > 90 && Math.abs(g - b) < 45
}

/** As many letters are read at a glance; more of them all in red are a wall. */
const BRIEF = 160
/** How a bot's red card is drawn, by what it says in Markdown: '' where it is none. One short paragraph is red as a whole
 *  (`brief`). More than that is written as any message, and only the bold words it begins with are red (`led`). */
export function redCard(accent: number | null | undefined, words: string): '' | 'red' | 'red brief' | 'red led' {
  if (!saysFailed(accent)) return ''
  const said = words.trim(), one = !/\n[ \t]*\n|(^|\n)[ \t]*(#{1,3} |[-*] |\d+\. |>|\||```)/.test(said)
  return one && plain(said).length <= BRIEF ? 'red brief' : /^(\*\*(?!\*)|#{1,3} )/.test(said) ? 'red led' : 'red'
}
