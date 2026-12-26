// As the app starts, and as its line comes back, the page asks for some twenty things at once: lists, counts, jobs, links.
// On a weak line their answers share it with the chat he looks at, and are several times its size: it came twice as late.
// So the chat and the state it needs go first, and the page's other reads wait until those are in. Not what he asks for
// himself: his first press lets everything go. And no longer than this, should the answer be lost.
const MOST_MS = 5_000

let now: { chats: readonly string[]; over: Promise<void>; end: () => void } | undefined

/** `answers`: what brings these chats and the state. */
export function chatsFirst(chats: readonly string[], answers: ReadonlyArray<Promise<unknown>>) {
  now?.end()
  let go = () => {}
  const over = new Promise<void>((done) => { go = done })
  const end = () => {
    if (now === one) now = undefined
    clearTimeout(timer)
    go()
  }
  const one = now = { chats, over, end }, timer = setTimeout(end, MOST_MS)
  void Promise.allSettled(answers).then(end)
}
if (typeof document !== 'undefined') for (const press of ['pointerdown', 'keydown']) document.addEventListener(press, () => now?.end(), { capture: true, passive: true })

/** He opened a chat, also by an alert or a link, which no press on the page says: it waits for none of those before it. */
export function opens(chat: string) { if (now && !now.chats.includes(chat)) now.end() }

// What stands over the message box (its run, what waits to be sent) is of the chat too, and small.
const ofChat = (path: string, chat: string) =>
  path.startsWith(`/client/channels/${chat}/messages`) || path === `/client/threads/${chat}/live` || path === `/client/threads/${chat}/queue`

/** What a read of the page waits for before it goes. Nothing: it goes at once. */
export const itsTurn = (path: string): Promise<void> | undefined =>
  now && !/^\/client\/(state|auth)\b/.test(path) && !now.chats.some((chat) => ofChat(path, chat)) ? now.over : undefined
