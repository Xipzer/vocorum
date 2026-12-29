// A message as it stands in the chat, for a card that asks about it: whatever it is made of, looked at and not used. Drawn a second
// time its players, polls and requests would each be there twice; this is a copy of its row, which nothing in it answers to.

import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { letGo } from './let-go.ts'

// Who wrote it stands over it in any case, also where the chat leaves that out under the message before.
const NOT_ITS_WORDS = '.message-head, .reactions, .send-waiting, iframe'

export function StillMessage({ id, head, says }: { id: string; /** Who wrote it, and when. */ head: ReactNode; /** For a reader, to whom the copy is nothing. */ says: string }) {
  const box = useRef<HTMLDivElement>(null), words = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const body = document.getElementById(`m-${id}`)?.querySelector('.message-body')
    if (!body) return
    const copy = body.cloneNode(true) as HTMLElement
    for (const el of copy.querySelectorAll(NOT_ITS_WORDS)) el.remove()
    for (const player of copy.querySelectorAll<HTMLMediaElement>('video, audio')) {
      player.removeAttribute('autoplay')
      letGo(player)
    }
    for (const el of copy.querySelectorAll('[id]')) el.removeAttribute('id')
    words.current!.replaceChildren(...copy.childNodes)
  }, [id])
  // What has no room ends in a fade; what has it stands whole.
  useLayoutEffect(() => {
    const el = box.current!, watch = new ResizeObserver(() => el.toggleAttribute('data-fades', el.scrollHeight > el.clientHeight + 1))
    for (const part of [el, el.firstElementChild!]) watch.observe(part)
    return () => watch.disconnect()
  }, [])
  return <><p className="visually-hidden">{says}</p><div ref={box} className="still-message" inert><div className="message"><div className="message-body">{head}<div ref={words} /></div></div></div></>
}
