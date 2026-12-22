// What he pressed that waits for a hub that is away (writes.ts): said on the thing he pressed, with a way to call
// it off, and for what has no place on screen, counted on the connection's pill (App.tsx OfflineNotice).

import { useLayoutEffect, useSyncExternalStore } from 'react'
import { pressOn } from './api.ts'
import { callOff, waits } from './writes.ts'
import { WaitLine } from './WaitRing.tsx'

// Things that say it themselves, by how many places they are drawn in.
const here = new Map<string, number>()

/** Waiting for the hub, about `thing`. The caller draws it (WaitingLine, a form's button) while this is true. */
export function useWaiting(thing: string | null) {
  const waiting = useSyncExternalStore(waits.watch, () => waits.now().some((p) => p.thing === thing))
  useLayoutEffect(() => {
    if (thing === null) return
    here.set(thing, (here.get(thing) ?? 0) + 1)
    waits.changed()
    return () => {
      const left = here.get(thing)! - 1
      if (left) here.set(thing, left)
      else here.delete(thing)
      waits.changed()
    }
  }, [thing])
  return waiting
}

const elsewhere = () => waits.now().filter((p) => !here.has(p.thing))
/** How many wait with nothing on screen to say so. */
export const useWaitsElsewhere = () => useSyncExternalStore(waits.watch, () => elsewhere().length)
export const callOffElsewhere = () => { for (const { thing } of elsewhere()) callOff(thing) }
export const waitsText = (n: number) => `${n} ${n === 1 ? 'action' : 'actions'} waiting`

export function WaitingLine({ thing }: { thing: string }) {
  return useWaiting(thing) ? <div className="send-waiting" role="status"><span><WaitLine>Waiting for the hub</WaitLine></span> <button type="button" className="link-button" onClick={() => callOff(thing)}>Cancel</button></div> : null
}

/** The same for any button or menu of one message. */
export function PressesWaiting({ channelId, messageId }: { channelId: string; messageId: string }) {
  return <WaitingLine thing={pressOn({ channelId, messageId })} />
}
