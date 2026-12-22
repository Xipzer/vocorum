// The hub's copy of a video this app has no decoder for, one that every app can play (src/video-copies.ts). It is
// asked for once the person wanted to see the video: a player here learns what it lacks only when it is played.
import { createContext, useContext, useEffect, useState } from 'react'
import { call } from './api.ts'
import { onReconnect } from './hub-away.ts'
import { store } from './store.ts'

/** The message whose files are shown here: the hub gives a copy only to who may read it. */
export const MessagePlace = createContext<{ channelId: string; messageId: string } | null>(null)

type Copy = { state: 'ready'; url: string } | { state: 'making'; done: number } | { state: 'none' } | { state: 'away' }
const ATTACHMENT = /^\/attachments\/(\d+)\//
// Those that are there: a video opened again, or from its tile in the viewer, is shown by its copy at once.
const ready = new Map<string, string>()

/** `src`: what to play. `making`: how far its copy is, 0 to 1, while there is one on its way. */
export function useVideoCopy(url: string, lacks: (src: string) => boolean): { src: string; making?: number } {
  const place = useContext(MessagePlace), id = ATTACHMENT.exec(url)?.[1]
  const [copy, setCopy] = useState<Copy | null>(null)
  const src = (id && ready.get(id)) ?? url
  const wanted = Boolean(place && id && src === url && lacks(url) && copy?.state !== 'none' && store.data.state?.features?.includes('video-copies'))
  const channelId = place?.channelId, messageId = place?.messageId
  useEffect(() => {
    if (!wanted) return
    let here = true
    const take = (now: Copy) => {
      if (!here) return
      if (now.state === 'ready') ready.set(id!, now.url)
      setCopy(now)
    }
    // Asking again makes nothing twice: after the hub was away its word may have been missed.
    const ask = () => void call<Copy>(`/client/channels/${channelId}/messages/${messageId}/playable/${id}`, { method: 'POST', json: {} }).then(take, (e: { status?: number }) => take({ state: e.status ? 'none' : 'away' }))
    const off = store.onEvent((type, data) => {
      if (type === 'RESYNC') ask()
      else if (type === 'VIDEO_COPY' && data.attachment_id === id && data.message_id === messageId) take(data as Copy)
    })
    const again = onReconnect(ask)
    ask()
    return () => { here = false; off(); again() }
  }, [wanted, id, channelId, messageId])
  // With the hub away nothing is being made; it is asked again when the hub is back.
  return { src, ...(wanted && copy?.state !== 'away' && { making: copy?.state === 'making' ? copy.done : 0 }) }
}
