// Discord's banner on a locked thread, under the chat's header: "This thread has been locked. Only
// moderators can send messages.", with Unlock for who may manage threads (the hub's rule for locking:
// Manage Threads, as on Discord). Unlocked, the banner goes when the hub's thread update arrives.
// An archived thread says so in the same place, with Unarchive for who may (its starter too). The
// message box stays: a message opens the thread again, as on Discord.

import { useState } from 'react'
import { api, type Channel } from './api.ts'
import { orNotDone } from './hub-away.ts'
import { can, P } from './perms.ts'
import { store, THREAD_TYPES } from './store.ts'
import { Waits } from './WaitRing.tsx'

export function LockedBanner({ channel }: { channel: Channel }) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const { locked, archived } = channel.thread_metadata ?? {}
  if (!THREAD_TYPES.has(channel.type) || !(locked || archived)) return null
  const mayOpen = can(P.MANAGE_THREADS, channel) || (!locked && channel.owner_id === store.data.state?.me.id)
  const open = () => {
    setBusy(true)
    setFailed(false)
    void orNotDone(api.patchThread(channel.id, locked ? { locked: false } : { archived: false }), locked ? 'The thread was not unlocked.' : 'The thread was not unarchived.')
      .then(() => store.madeGood(channel.id))
      .catch((e: Error) => { setFailed(true); store.failed(e) })
      .finally(() => setBusy(false))
  }
  return (
    <div className="locked-banner" role="status">
      <span>{locked ? 'This thread has been locked. Only moderators can send messages.' : 'This session is archived.'}</span>
      {mayOpen && (
        <button type="button" className={"button locked-unlock"} disabled={busy} onClick={open}>
          <Waits on={busy} failed={failed}>{locked ? 'Unlock' : 'Unarchive'}</Waits>
        </button>
      )}
    </div>
  )
}
