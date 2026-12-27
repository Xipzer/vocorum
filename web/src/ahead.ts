// What every start asks the hub first is known before the page's big script is read: who is signed in, the state, and the
// chat in the address. So the small script in the head (public/theme.js) asks it at once, and the answers come while the big
// one is still being read. They are taken here, each once, and only for a question that is word for word the same:
// anything else this page asks itself, as if nothing had been asked before.
import { lastOwner } from './kept-owner.ts'

type Asked = { headers: Record<string, string>; answer: Promise<Response>; stop: AbortController }
const KEY = 'askAhead'
// An answer older than this is nobody's: something else than the start asks.
const MOST_MS = 10_000

/** `state`: what the device keeps of it (kept-answer.ts). `more`: what this page adds to the question for a start's chat,
 *  behind the words the small script knows by itself. */
type Next = { owner: string | null; state: string; more?: string }
const kept = (): Next | null => {
  try { return JSON.parse(localStorage.getItem(KEY) ?? 'null') } catch { return null }
}
const keep = (next: Next) => {
  try { localStorage.setItem(KEY, JSON.stringify(next)) } catch { /* It asks once its script is read. */ }
}

/** The next start of this person asks for the state with these words. */
export const askAhead = (state: string) => keep({ ...kept(), owner: lastOwner(), state, ...(words !== undefined && { more: words }) })
let words: string | undefined
/** What the next start adds to its question for the chat is known by now: this start may have asked before it was. */
export function askMore(more: string) {
  words = more
  const next = kept()
  if (next && (next.more ?? '') !== more) keep({ ...next, more })
}
export const forgetAhead = () => localStorage.removeItem(KEY)

// A page that asks for that chat in other words than the small script has it do so from the next start on.
const CHAT = /^\/client\/channels\/(\d+)\/messages\?limit=50&read=\d+(.*)$/
let learnt = false
function learn(path: string) {
  const [, chat, more] = CHAT.exec(path) ?? [], next = kept()
  if (learnt || !chat || !next || performance.now() > MOST_MS || location.hash !== `#/c/${chat}`) return
  learnt = true
  if ((next.more ?? '') !== more) keep({ ...next, more })
}

/** The answer to this question, if it was asked ahead; `ask` where it was not, or came to nothing. */
export function askedAhead(path: string, headers: Headers, signal: AbortSignal | null | undefined, ask: () => Promise<Response>): Promise<Response> {
  learn(path)
  const all = (globalThis as { askedAhead?: Record<string, Asked> }).askedAhead, one = all?.[path]
  if (!one) return ask()
  delete all[path]
  const end = () => one.stop.abort(), said = [...headers], same = said.length === Object.keys(one.headers).length && said.every(([name, value]) => one.headers[name] === value)
  if (!same || signal?.aborted || performance.now() > MOST_MS) { end(); return ask() }
  signal?.addEventListener('abort', end, { once: true })
  return one.answer.then((answer) => (answer.ok ? answer : ask()), ask)
}
