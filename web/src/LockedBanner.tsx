// Discord's banner on a locked thread, under the chat's header: "This thread has been locked. Only
// moderators can send messages.", with Unlock for who may manage threads (the hub's rule for locking:
// Manage Threads, as on Discord). Unlocked, the banner goes when the hub's thread update arrives.

import { useState } from 'react'
import { api, type Channel } from './api.ts'
import { orNotDone } from './hub-away.ts'
import { can, P } from './perms.ts'
import { store, THREAD_TYPES } from './store.ts'
import { Waits } from './WaitRing.tsx'

export function LockedBanner({ channel }: { channel: Channel }) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  if (!THREAD_TYPES.has(channel.type) || !channel.thread_metadata?.locked) return null
  const unlock = () => {
    setBusy(true)
    setFailed(false)
    void orNotDone(api.patchThread(channel.id, { locked: false }), 'The thread was not unlocked.')
      .catch((e: Error) => { setFailed(true); store.failed(e) })
      .finally(() => setBusy(false))
  }
  return (
    <div className="locked-banner" role="status">
      <span>This thread has been locked. Only moderators can send messages.</span>
      {can(P.MANAGE_THREADS, channel) && (
        <button type="button" className={"button locked-unlock"} disabled={busy} onClick={unlock}>
          <Waits on={busy} failed={failed}>Unlock</Waits>
        </button>
      )}
    </div>
  )
}
