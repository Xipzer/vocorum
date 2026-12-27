// Log Out asks first, as Discord's: a small dialog with a red Log Out and Cancel, from the
// settings list and the user panel's menu alike (one host, mounted once in the app).

import { useEffect, useState } from 'react'
import { Dialog } from './Dialog.tsx'
import { FormError } from './ErrorNote.tsx'
import { failureText } from './failure.ts'
import { useHubName, useOtherHubs } from './hubs/hubs.ts'
import { PressButton } from './PressButton.tsx'
import { signOut } from './signout.ts'
import { store, useStore } from './store.ts'
import { sideBySide } from './direction.ts'

let open: (() => void) | null = null
export const askLogOut = () => open?.()

export function LogOutHost() {
  const access = useStore(d => d.viewerVersion)
  const [request, setRequest] = useState<{ access?: number; current: () => boolean } | null>(null)
  useEffect(() => {
    open = () => { setError(''); setRequest({ access: store.data.viewerVersion, current: store.viewerGuard() }) }
    return () => void (open = null)
  }, [])
  const [error, setError] = useState('')
  const here = useHubName(), others = useOtherHubs()
  if (!request || request.access !== access || !request.current()) return null
  const confirm = () => {
    if (!request.current() || request.access !== store.data.viewerVersion) return
    setError('')
    return signOut().catch((e) => { setError(failureText(e)); return false })
  }
  return (
    <Dialog
      title="Log Out"
      className="log-out"
      onClose={() => setRequest(null)}
      footer={(close) => (
        <>
          <button type="button" className="button" onClick={close}>
            Cancel
          </button>
          <PressButton className="button danger" onPress={confirm}>Log Out</PressButton>
        </>
      )}
    >
      <p>Are you sure you want to log out{here && ` of ${here}`}?</p>
      <FormError>{error}</FormError>
      {here && <p>{sideBySide(others.map((h) => h.name), ' and ')} {others.length > 1 ? 'stay' : 'stays'} in this app.</p>}
    </Dialog>
  )
}
