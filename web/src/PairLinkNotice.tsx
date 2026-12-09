// A pairing link opened in an app that is already signed in (a QR code scanned with this device's
// own camera, or Open in app pressed here): the app has nothing to pair, so it says why and what
// to do instead. Mounted once in the signed-in app; the first screen (NativeLogin) has the rest.

import { useEffect, useState } from 'react'
import { Dialog } from './Dialog.tsx'
import { appInfo, native } from './native.ts'

const SAID = 'pair-link-said'

const hostOf = (url: string | null, param?: string) => {
  try {
    const u = new URL(url ?? '')
    return (param ? u.searchParams.get(param) : u.hostname)?.toLowerCase() || null
  } catch {
    return null
  }
}
const short = (name: string) => (name.endsWith('.ts.net') ? name.split('.')[0]! : name)

export function PairLinkHost() {
  const [told, setTold] = useState<{ here: string; there: string | null } | null>(null)
  useEffect(() => {
    if (!native) return
    const look = () =>
      void appInfo()
        .then((i) => {
          const link = i.pendingLink
          // Once per link: the app keeps it until it is used or the app closes.
          if (!link || !i.paired || sessionStorage.getItem(SAID) === link) return
          sessionStorage.setItem(SAID, link)
          const here = hostOf(i.origin)
          const there = hostOf(link, 'h')
          if (here) setTold({ here: short(here), there: there && there !== here ? short(there) : null })
        })
        .catch(() => {})
    look()
    window.addEventListener('vocorum-pair-link', look)
    return () => window.removeEventListener('vocorum-pair-link', look)
  }, [])
  if (!told) return null
  return (
    <Dialog
      title={told.there ? `This app is on ${told.here}` : 'Already added'}
      className="pair-link-notice"
      onClose={() => setTold(null)}
      footer={(close) => (
        <button type="button" className="button medium" onClick={close}>
          Close
        </button>
      )}
    >
      {told.there ? (
        <p>
          That code adds a device to {told.there}, and this app is signed in to {told.here}. To move this app to {told.there}, log out here first, then open the code again.
        </p>
      ) : (
        <p>This device is already added to {told.here}, so there is nothing to do here. To add another device, scan the code with that device.</p>
      )}
    </Dialog>
  )
}
