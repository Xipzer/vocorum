// Log Out asks first, as Discord's: a small dialog with a red Log Out and Cancel, from the
// settings list and the user panel's menu alike (one host, mounted once in the app).

import { useEffect, useState } from 'react'
import { Dialog } from './Dialog.tsx'
import { useHubName, useOtherHubs } from './hubs/hubs.ts'
import { signOut } from './signout.ts'
import { store, useStore } from './store.ts'

let open: (() => void) | null = null
export const askLogOut = () => open?.()

export function LogOutHost() {
  const access = useStore(d => d.viewerVersion)
  const [request, setRequest] = useState<{ access?: number; current: () => boolean } | null>(null)
  useEffect(() => {
    open = () => setRequest({ access: store.data.viewerVersion, current: store.viewerGuard() })
    return () => void (open = null)
  }, [])
  const here = useHubName(), others = useOtherHubs()
  if (!request || request.access !== access || !request.current()) return null
  const confirm = () => {
    if (request.current() && request.access === store.data.viewerVersion) void signOut()
  }
  return (
    <Dialog
      title="Log Out"
      className="log-out"
      onClose={() => setRequest(null)}
      footer={(close) => (
        <>
          <button type="button" className="button medium" onClick={close}>
            Cancel
          </button>
          <button type="button" className="button medium danger" onClick={confirm}>
            Log Out
          </button>
        </>
      )}
    >
      <p>Are you sure you want to log out{here && ` of ${here}`}? This device will need a new pairing code to sign in again.</p>
      {here && <p>{others.map((h) => h.name).join(' and ')} {others.length > 1 ? 'stay' : 'stays'} in this app.</p>}
    </Dialog>
  )
}
