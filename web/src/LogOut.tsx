// Log Out asks first, as Discord's: a small dialog with a red Log Out and Cancel, from the
// settings list and the user panel's menu alike (one host, mounted once in the app).

import { useEffect, useState } from 'react'
import { Dialog } from './Dialog.tsx'
import { signOut } from './signout.ts'

let open: (() => void) | null = null
export const askLogOut = () => (open ? open() : void signOut())

export function LogOutHost() {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    open = () => setShown(true)
    return () => void (open = null)
  }, [])
  if (!shown) return null
  return (
    <Dialog
      title="Log Out"
      className="log-out"
      onClose={() => setShown(false)}
      footer={(close) => (
        <>
          <button type="button" className="button medium" onClick={close}>
            Cancel
          </button>
          <button type="button" className="button medium danger" onClick={() => void signOut()}>
            Log Out
          </button>
        </>
      )}
    >
      <p>Are you sure you want to log out? This device will need a new pairing code to sign in again.</p>
    </Dialog>
  )
}
