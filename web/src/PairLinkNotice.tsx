// A pairing link opened in an app that is already signed in (a QR code scanned with this device's
// own camera, or Open in app pressed here): the app has nothing to pair, so it says why and what
// to do instead. Another hub's code goes to a browser: logging out for it would take his own hub out of the app. Mounted once in the signed-in app; the first screen (NativeLogin) has the rest.

import { useEffect, useState } from 'react'
import { Dialog } from './Dialog.tsx'
import { HubLink } from './hubs/Hubs.tsx'
import { addHub } from './hubs/hubs.ts'
import { appCan, appInfo, linkAnswered, native } from './native.ts'
import { openOutside } from './outside.ts'
import { linkSign } from './pair-link.ts'

const SAID = 'pair-link-said'

const hostOf = (url: string | null, param?: string) => {
  try {
    const u = new URL(url ?? '')
    return (param ? u.searchParams.get(param) : u.hostname)?.toLowerCase() || null
  } catch {
    return null
  }
}
/** The hub's setup page with the code filled in (private-listener.ts pairingLinks), or null when the link has no address for it. */
const setupPage = (link: string) => {
  try {
    const { searchParams: q } = new URL(link), at = (k: string) => q.get(k) ?? ''
    if (!/^(\d{1,3}(\.\d{1,3}){3}|[\da-f]*:[\da-f:.]+)$/i.test(at('a')) || !/^\d{1,5}$/.test(at('hp')) || !at('c')) return null
    return `http://${at('a').includes(':') ? `[${at('a')}]` : at('a')}:${at('hp')}/?${new URLSearchParams({ code: at('c'), h: at('h'), p: at('p'), fp: at('fp') })}`
  } catch {
    return null
  }
}
const short = (name: string) => (name.endsWith('.ts.net') ? name.split('.')[0]! : name)

export function PairLinkHost() {
  const [told, setTold] = useState<{ link: string; here: string; there: string | null; page: string | null } | null>(null)
  const [add, setAdd] = useState<{ link: string; here: string } | null>(null)
  useEffect(() => {
    if (!native) return
    const look = () =>
      void appInfo()
        .then((i) => {
          const link = i.pendingLink
          // Once per link: the app keeps it until it is answered, and an older app until it closes.
          if (!link || !i.paired || sessionStorage.getItem(SAID) === linkSign(link)) return
          sessionStorage.setItem(SAID, linkSign(link))
          const here = hostOf(i.origin)
          const there = hostOf(link, 'h')
          if (here && appCan('two-hubs')) return setAdd({ link, here: i.place?.name ?? short(here) })
          if (here) setTold({ link, here: short(here), there: there && there !== here ? short(there) : null, page: setupPage(link) })
        })
        .catch(() => {})
    look()
    window.addEventListener('vocorum-pair-link', look)
    return () => window.removeEventListener('vocorum-pair-link', look)
  }, [])
  if (add) return <HubLink key={add.link} link={add.link} beside={add.here} add={(name) => addHub({ link: add.link, name })} mine={() => { setAdd(null); setTold({ link: add.link, here: add.here, there: null, page: null }) }} onClose={() => { void linkAnswered(add.link); setAdd(null) }} />
  if (!told) return null
  return (
    <Dialog
      title={told.there ? `This app is on ${told.here}` : 'Already added'}
      className="pair-link-notice"
      onClose={() => { void linkAnswered(told.link); setTold(null) }}
      footer={(close) => (
        <>
          <button type="button" className="button" onClick={close}>
            Close
          </button>
          {told.there && told.page && (
            <button type="button" className="button primary" onClick={() => { openOutside(told.page!); close() }}>
              Open in Browser
            </button>
          )}
        </>
      )}
    >
      {told.there ? (
        <p>
          That code is for {told.there}. Open it in a browser: here it would sign you out of {told.here}.
        </p>
      ) : (
        <p>This device is on {told.here} already. Scan the code with the one you want to add.</p>
      )}
    </Dialog>
  )
}
