import { useEffect, useState } from 'react'
import { api, type Channel, type HubState } from '../api.ts'
import { store, useStore } from '../store.ts'
import { callIn, noCall } from './dm-calls.ts'

// The hub rings no sooner than this after the last ring began.
const REST_MS = 10_000

/** Alone in the call and it no longer rings. Drawn for as long as he is in it: it has to have seen the last ring begin. */
export function RingAgain({ channel, state }: { channel: Channel; state: HubState }) {
  const now = callIn(state, channel.id)
  const rings = Boolean(now?.ringing.length)
  const why = useStore(() => noCall(channel.id))
  const [rang, setRang] = useState(0)
  const [rests, setRests] = useState(false)
  useEffect(() => { if (rings) setRang(performance.now()) }, [rings])
  useEffect(() => {
    if (!rang) return
    setRests(true)
    const timer = window.setTimeout(() => setRests(false), REST_MS)
    return () => window.clearTimeout(timer)
  }, [rang])
  if (!now || rings || now.people.some((p) => p.user_id !== state.me.id)) return null
  if (why) return <p className="call-away" role="status">{why}</p>
  return <button type="button" className="button ring-again" disabled={rests} onClick={() => void api.ringCall(channel.id).catch(() => store.fail('It did not ring. Try again.'))}>Ring again</button>
}
