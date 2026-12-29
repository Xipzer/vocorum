// The backup's key put where this device keeps passwords, on a press: a phone asks where in its share sheet, a browser that can
// be asked to save a password asks him that. Neither tells what became of it. Null where there is no such way.

import { native } from './native.ts'
import { isMobile } from './viewport.ts'
import { atHub } from './why-away.ts'

type Asked = new (data: { id: string; name: string; password: string }) => Credential

/** True: he was asked. False: he left the sheet. */
export function keySaver(): ((key: string) => Promise<boolean>) | null {
  if (isMobile()) return typeof navigator.share !== 'function' ? null : (key) => navigator.share({ title: 'Vocorum backup', text: `The key of my Vocorum backup: ${key}` }).then(() => true, (error: Error) => {
    if (error.name === 'AbortError') return false
    throw error
  })
  const { PasswordCredential } = window as { PasswordCredential?: Asked }
  // The app for a computer has no place for passwords, whatever its web view says; and on the hub's own the key would be lost with it.
  if (native || !PasswordCredential || atHub()) return null
  return async (key) => { await navigator.credentials.store(new PasswordCredential({ id: 'Vocorum backup', name: 'Vocorum backup', password: key })); return true }
}
