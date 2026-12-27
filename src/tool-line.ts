// Kimaki's tool lines, which a chat folds into "N steps" (web/src/steps.ts), for the page and the hub.
const TOOL_LINE = /^(-# (.*(┣|◼︎|◼|■)|\s*⨯\s|\s*\*?_?(thinking\b|thought\s*·\s*\d))|(┣|◼︎|◼|■|⨯)\s)/

/** One line of Kimaki's: a tool line or a thought. */
export const isToolLine = (line: string) => TOOL_LINE.test(line)

type Said = { content?: string; author: { bot?: boolean }; attachments: unknown[]; components?: unknown[]; embeds: unknown[] }

/** A bot message made only of tool lines. */
export function onlyTools(m: Said) {
  if (!m.author.bot || m.attachments.length || m.components?.length || m.embeds.length || !m.content) return false
  const lines = m.content.split('\n').filter((l) => l.trim())
  return lines.length > 0 && lines.every(isToolLine)
}

// Rows for a screen and a half, most of them being a line or two.
const ROWS = 20
/** Whether a chat opened on these messages fills its screen: tool lines after one another are one row. */
export const fillsScreen = (messages: Said[]) => messages.filter((m, i) => !(i && onlyTools(m) && onlyTools(messages[i - 1]!))).length >= ROWS
