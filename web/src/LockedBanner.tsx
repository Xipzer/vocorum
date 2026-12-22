// Discord's banner on a locked thread, under the chat's header: "This thread has been locked. Only
// moderators can send messages.", with Unlock for who may manage threads (the hub's rule for locking:
// Manage Threads, as on Discord). Unlocked, the banner goes when the hub's thread update arrives.

import { useState } from 'react'
import { api, type Channel } from './api.ts'
import { whenHubAnswers } from './hub-away.ts'
import { can, P } from './perms.ts'
import { store, THREAD_TYPES } from './store.ts'

export function LockedBanner({ channel }: { channel: Channel }) {
  const [busy, setBusy] = useState(false)
  if (!THREAD_TYPES.has(channel.type) || !channel.thread_metadata?.locked) return null
  const unlock = () => {
    setBusy(true)
    void whenHubAnswers(() => api.patchThread(channel.id, { locked: false }), 'The thread was not unlocked.')
      .catch(store.failed)
      .finally(() => setBusy(false))
  }
  return (
    <div className="locked-banner" role="status">
      <span>This thread has been locked. Only moderators can send messages.</span>
      {can(P.MANAGE_THREADS, channel) && (
        <button type="button" className={`button locked-unlock${busy ? ' busy' : ''}`} disabled={busy} onClick={unlock}>
          Unlock
        </button>
      )}
    </div>
  )
}
