// Log Out asks first, from the settings list and the user panel's menu alike (one host, mounted once in the app).

import { useEffect, useState } from 'react'
import { Confirm } from './Confirm.tsx'
import { failureText } from './failure.ts'
import { useHubName, useOtherHubs } from './hubs/hubs.ts'
import { signOut } from './signout.ts'
import { store, useStore } from './store.ts'
import { inSentence, sideBySide } from './direction.ts'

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
  return <Confirm title={here ? `Log out of ${inSentence(here)}?` : 'Log out?'} action="Log Out" icon="signout" danger wrong={error || null} onClose={() => setRequest(null)} onConfirm={confirm}
    line={`You need a new code to come back.${here && others.length ? ` ${sideBySide(others.map((h) => h.name), ' and ')} ${others.length > 1 ? 'stay' : 'stays'} in this app.` : ''}`} />
}
