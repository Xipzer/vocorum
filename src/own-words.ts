// What the writer of a message says in it. A small line (-#) shows something beside the talk: a
// tool, a status, or the prompt somebody sent the agent (Kimaki writes every line of those small).
// A quote and code are somebody's words too, or an example. None of these is the writer speaking,
// so an agent's question to its owner is looked for only in what is left. Shared with the app: no
// Node or DOM here.
export function ownWords(content: string): string {
  const said: string[] = []
  let fence = ''
  for (const line of content.split('\n')) {
    if (fence) {
      if (line.includes(fence)) fence = ''
      continue
    }
    fence = /^\s*(```|~~~)[^`]*$/.exec(line)?.[1] ?? ''
    if (fence || /^\s*(-#|>)( |$)/.test(line)) continue
    if (/^\s*>>>( |$)/.test(line)) break
    said.push(line)
  }
  return said.join('\n').replace(/(?<!`)(`{1,3})(?!`)[^`\n]+\1(?!`)/g, ' ')
}

/** Whether the writer names this person in their own words. An agent's turn-end ping is a quote. */
export const speaksTo = (content: string, userId: string) => new RegExp(`<@!?${userId}>`).test(ownWords(content))
