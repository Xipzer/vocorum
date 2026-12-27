// What every start asks the hub first is known before the page's big script is read: who is signed in, the state, and the
// chat in the address. So the small script in the head (public/theme.js) asks it at once, and the answers come while the big
// one is still being read. They are taken here, each once, and only for a question that is word for word the same:
// anything else this page asks itself, as if nothing had been asked before.
import { lastOwner } from './kept-owner.ts'

type Asked = { headers: Record<string, string>; answer: Promise<Response>; stop: AbortController }
const KEY = 'askAhead'
// An answer older than this is nobody's: something else than the start asks.
const MOST_MS = 10_000

/** The next start of this person asks for the state with these words (what the device keeps of it: kept-answer.ts). */
export function askAhead(state: string) {
  try { localStorage.setItem(KEY, JSON.stringify({ owner: lastOwner(), state })) } catch { /* It asks once its script is read. */ }
}
export const forgetAhead = () => localStorage.removeItem(KEY)

/** The answer to this question, if it was asked ahead; `ask` where it was not, or came to nothing. */
export function askedAhead(path: string, headers: Headers, signal: AbortSignal | null | undefined, ask: () => Promise<Response>): Promise<Response> {
  const all = (globalThis as { askedAhead?: Record<string, Asked> }).askedAhead, one = all?.[path]
  if (!one) return ask()
  delete all[path]
  const end = () => one.stop.abort(), said = [...headers], same = said.length === Object.keys(one.headers).length && said.every(([name, value]) => one.headers[name] === value)
  if (!same || signal?.aborted || performance.now() > MOST_MS) { end(); return ask() }
  signal?.addEventListener('abort', end, { once: true })
  return one.answer.then((answer) => (answer.ok ? answer : ask()), ask)
}
