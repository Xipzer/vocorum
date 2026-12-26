// The app's first screen. Quick setup, the default: scan the QR code a signed-in device shows
// (Settings, Devices, Add a device) or type its short code, and the app finds the hub itself.
// Advanced setup, behind a quiet link on every quick screen and offered when quick setup fails:
// the hub's address and ports, its certificate fingerprint, a code or pairing link, and this
// device's name. What was filled in carries over both ways. A signed-in browser on this same
// device can also hand its sign-in over with one tap: the app pairs from that link by itself.

import { whyOut } from './signout.ts'
import { useEffect, useRef, useState, type ClipboardEvent } from 'react'
import { useRowsGlide } from './rows-glide.ts'
import { loginError } from './login.ts'
import { ADD_HUB, HubLink, LeaveFirstScreen } from './hubs/Hubs.tsx'
import { hubFailure, nameHub, useHubName, useOtherHubs } from './hubs/hubs.ts'
import { appCan, appInfo, pairApp, pairAppAdvanced, pairAppByCode, scanQr, signInApp } from './native.ts'
import { canBeCode, hubAddressOf, pairLinkOf, usualPort, withPort } from './pair-link.ts'
import { PasteField } from './PasteField.tsx'
import { FormError } from './ErrorNote.tsx'
import { WaitLine } from './WaitRing.tsx'

type Step = 'start' | 'code' | 'advanced'

// "ABC123", "abc 123" or "ABC-123" all read as ABC123.
// The app's camera, by the name of either app build.
const YES_LINK = 'pair-link-yes'
const canScan = () => appCan('scan') || appCan('scan-qr')

const clean = (text: string) => text.toUpperCase().replace(/[^A-Z0-9]/g, '')

const hubOf = (link: string) => {
  try {
    return new URL(link).searchParams.get('h')?.split('.')[0] ?? null
  } catch {
    return null
  }
}

// Why quick setup failed, in plain words with its one fix. The app's errors start with one of
// these words (the hub's own say which code problem it was; see web/src/login.ts). `then` is what
// the screen offers next: the hub name field, or Advanced setup with everything kept.
// `advanced`: the words in Advanced setup itself, where that is no way on.
export const FAILURES: Record<string, { text: string; advanced?: string; then?: 'hub' | 'advanced' | 'code' }> = {
  NO_HUB: { text: 'Your hub was not found. Type the hub name shown under the code.', then: 'hub' },
  NOT_ON_TAILNET: { text: 'Open Tailscale, sign in with your hub’s account, then try again.' },
  HUB_UNREACHABLE: { text: 'Your hub did not answer. Check that its computer is on and online.', advanced: 'Nothing answered there. Check the address and the setup port.', then: 'advanced' },
  NOT_A_HUB: { text: 'That is not a Vocorum hub. Check the hub name under the code.', advanced: 'That is not a Vocorum hub. Check the address and the setup port.', then: 'hub' },
  NO_NETWORK: { text: 'This device is offline. Connect it, then try again.' },
  NO_CAMERA: { text: 'This device has no camera here. Enter the code instead.', then: 'code' },
  CAMERA_DENIED: { text: 'Allow the camera in Settings, Vocorum, or enter the code instead.', then: 'code' },
  NOT_VOCORUM: { text: 'That QR code is not from Vocorum. Scan the one you were sent.' },
  CERT_MISMATCH: { text: "The hub's certificate doesn't match. Nothing was sent.", then: 'advanced' },
  NO_CODE: { text: 'That is no code. It is the 6 characters under the QR code.' },
  NOT_AN_ADDRESS: { text: 'That is not a hub name. It is shown under the code.', advanced: "That is not an address. Enter the hub's name or its IP address." },
  HUB_TOO_OLD: { text: 'Your hub is too old for codes. Scan the QR code, or update it.' },
}

/** `again`: the hub it was paired with holds another certificate now, so signing in there is not offered. `onBack`: the way back to the card that said so. */
export function NativeLogin({ again, onBack, onDone }: { again?: boolean; onBack?: () => void; onDone: () => void }) {
  const [paired, setPaired] = useState<string | null>(null)
  const [step, setStep] = useState<Step>('start')
  // One set of fields for both ways, so switching keeps what was typed.
  const [code, setCode] = useState('')
  const [hub, setHub] = useState<string | null>(null)
  // Empty: the app asks at the ports a hub usually has.
  const [port, setPort] = useState('')
  const [httpPort, setHttpPort] = useState('')
  const [fingerprint, setFingerprint] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<{ text: string; then?: 'hub' | 'advanced' | 'code' } | null>(null)
  // The last try ended because the hub's certificate was not the one it should be.
  const [doubted, setDoubted] = useState(false)
  // What the app did with a paste, until he goes on.
  const [moved, setMoved] = useState<string | null>(null)
  const handed = useRef<string | null>(null)
  // Another hub is in this app already, and this place is a new one for a further hub.
  const [further, setFurther] = useState(false)
  const called = useHubName(), others = useOtherHubs(), beside = others.find((h) => h.own) ?? others[0]
  const [asked, setAsked] = useState<string | null>(null)
  // More than one hub answered: what to call each, and where it is. The code went to none of them.
  const [hubs, setHubs] = useState<Array<[name: string, at: string]> | null>(null)
  const quieten = () => (setError(null), setMoved(null), setHubs(null))
  // What went wrong, from the app's 'WORD: message' or the hub's own words, as its sentence and fix.
  // `to`: the hub he had named, if any.
  const fail = (text: string, to = hub) => {
    // The app also says hub-not-found in words: the same as NO_HUB.
    const kind = /^([A-Z_]+): /.exec(text)?.[1] ?? (/hub-not-found/.test(text) ? 'NO_HUB' : undefined)
    const known = kind ? FAILURES[kind] : undefined, ofHubs = kind && hubFailure(text, '')
    setDoubted(kind === 'CERT_MISMATCH')
    if (ofHubs) setError({ text: ofHubs })
    else if (kind === 'WHICH_HUB') setHubs(text.split('\n').slice(1).map((line) => line.split('\t') as [string, string]))
    else if (kind === 'BAD_CODE') {
      // The app chose the hub: with two on his network it may have been the other one.
      const which = step === 'code' && !to?.trim() && /unknown pairing code/i.test(text)
      setError({ text: `${loginError(new Error(text.slice(kind.length + 2)))}${which ? ' If you have more than one hub, type its name.' : ''}` })
      if (which) setHub('')
    }
    else if (known) {
      setError(step === 'advanced' && known.advanced ? { text: known.advanced } : known)
      if (known.then === 'hub') setHub((h) => h ?? '')
    } else if (text !== 'cancelled') setError({ text: loginError(new Error(kind ? text.slice(kind.length + 2) : text)), then: 'advanced' })
  }
  const run = async (doing: string, fn: () => Promise<void>, to = hub) => {
    setBusy(doing)
    quieten()
    try {
      await fn()
      onDone()
    } catch (e) {
      // As the app said it: fail() reads its WORD first, then puts the rest in plain words.
      fail(e instanceof Error ? e.message : String(e), to)
    } finally {
      setBusy(null)
    }
  }
  useEffect(() => {
    const load = () =>
      void appInfo()
        .then((i) => {
          setPaired(i.paired && !again ? (i.origin ?? '') : null)
          setFurther(Boolean(i.place?.new && i.place.others))
          // Opened by a link, the app may have started pairing before this page listened.
          if (i.pairing) setBusy(`Adding this device to ${i.pairing}`)
          // A link opened here (a browser on this device handing over): with no hub yet this screen
          // pairs from it at once; with one, it waits in Advanced setup to be chosen.
          const pending = i.pendingLink
          if (!pending || handed.current === pending) return
          handed.current = pending
          setCode(pending)
          if (i.paired) setStep('advanced')
          // Without a question only while the app has no hub at all, or where he said yes to this link before: the name was
          // given with it. His yes is for that link alone, also when it came to nothing.
          else if (i.place?.others && (!i.place.named || (sessionStorage.getItem(YES_LINK) ?? pending) !== pending)) setAsked(pending)
          else (sessionStorage.setItem(YES_LINK, pending), void run(`Adding this device to ${hubOf(pending) ?? 'your hub'}`, () => pairApp(pending)))
        })
        .catch(() => {})
    load()
    // A link opened while the app has no hub: the app pairs from it at once and reports here.
    const pairing = (e: Event) => (setError(null), setBusy(`Adding this device to ${String((e as CustomEvent).detail ?? 'your hub')}…`))
    const done = () => (setBusy(null), onDone())
    const failed = (e: Event) => (setBusy(null), fail(String((e as CustomEvent).detail ?? 'That did not work. Try again.')))
    const events: Array<[string, (e: Event) => void]> = [['vocorum-pair-link', load], ['vocorum-pairing', pairing], ['vocorum-paired', done], ['vocorum-pair-failed', failed]]
    for (const [event, fn] of events) window.addEventListener(event, fn)
    return () => {
      for (const [event, fn] of events) window.removeEventListener(event, fn)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const scan = () =>
    void run('Adding this device', async () => {
      const text = await scanQr()
      if (text === null) throw new Error('cancelled')
      const found = pairLinkOf(text)
      if (!found) throw new Error(`NOT_VOCORUM: ${text}`)
      setCode(found)
      await pairApp(found)
    })
  const link = pairLinkOf(code)
  const typed = link ? '' : clean(code)
  const shown = typed.length > 3 && typed.length <= 6 ? `${typed.slice(0, 3)} ${typed.slice(3)}` : typed
  const type = (text: string) => setCode(pairLinkOf(text) ? text.trim() : clean(text).slice(0, 10))
  // The address and the ports as they are with this text for the address: a port in it goes to its own field, where he sees it.
  // http:// is the setup page's. Without either word it is the port the app talks on, unless it is known as a setup port. One given
  // in quick setup, whose one field takes both, is the setup port unless it is known as the other.
  const placed = (text: string, quick = false) => {
    const at = hubAddressOf(text)
    if (!at) return null
    const setup = at.web === 'http' || (!at.web && (at.port === httpPort || usualPort(at.port ?? '') === 'setup' || (quick && at.port !== port && usualPort(at.port ?? '') !== 'app')))
    return { hub: at.host, port: (!setup && at.port) || port, httpPort: (setup && at.port) || httpPort, code: at.code }
  }
  const place = (text: string, quick = false) => {
    const at = placed(text, quick)
    if (!at) return false
    setHub(at.hub)
    setPort(at.port)
    setHttpPort(at.httpPort)
    if (at.code) type(at.code)
    return true
  }
  const pasteAddress = (e: ClipboardEvent) => {
    const text = e.clipboardData.getData('text/plain'), at = hubAddressOf(text)
    if (!at?.port && !at?.web) return
    e.preventDefault()
    quieten()
    place(text)
  }
  // What can be no code never becomes one by its letters: an address goes to its field, and of anything else he is told.
  const pasteCode = (e: ClipboardEvent) => {
    const text = e.clipboardData.getData('text/plain')
    if (!text.trim() || pairLinkOf(text) || canBeCode(text)) return
    e.preventDefault()
    quieten()
    const at = /^\s*https?:/i.test(text) ? hubAddressOf(text) : null
    if (!at) return fail('NO_CODE: ')
    place(text)
    // Quick setup has one field for the place, with the port in it.
    if (step !== 'advanced') setHub(withPort(at.host, at.port))
    if (!at.code) setMoved(`That is your hub's address, so it is under ${step === 'advanced' ? 'Hub address' : 'Hub'} now. The code is the 6 characters shown under the QR code.`)
  }
  const go = (next: Step) => {
    quieten()
    setStep(next)
    if (!hub?.trim()) return
    if (next === 'advanced') place(hub, true)
    else if (step === 'advanced') {
      const at = placed(hub)
      if (at) setHub(withPort(at.hub, at.httpPort || at.port))
    }
  }
  // Advanced: a link carries everything; a code goes to the address given, checked against the
  // fingerprint when there is one.
  const advanced = (to = hub ?? '') =>
    void run('Adding this device', async () => {
      if (link) return void (await pairAppAdvanced({ link, name: name.trim() || null }))
      const at = placed(to)
      if (!at) throw new Error('NOT_AN_ADDRESS: ')
      place(to)
      await pairAppAdvanced({ address: at.hub, port: Number(at.port) || null, httpPort: Number(at.httpPort) || null, fingerprint: fingerprint.replace(/[^0-9a-fA-F]/g, '').toLowerCase() || null, code: typed, name: name.trim() || null })
    })
  const quick = (to = hub?.trim() || null) =>
    void run('Adding this device', async () => {
      if (link) return void (await pairApp(link))
      if (to && !hubAddressOf(to)) throw new Error('NOT_AN_ADDRESS: ')
      await pairAppByCode(typed, to)
    }, to)
  const add = (can: boolean) =>
    hubs ? (
      <>
        <p className="settings-note" role="status">More than one hub answered. Which one is your code from?</p>
        <div className="login-choices">
          {hubs.map(([called, at]) => (
            <button key={at} type="button" className="button wide" onClick={() => (setHub(at), step === 'advanced' ? advanced(at) : quick(at))}>
              {called}
            </button>
          ))}
        </div>
      </>
    ) : (
      <button className="button success wide" disabled={busy !== null || !can}>
        Add this device
      </button>
    )
  const quiet = (label: string, next: Step) => (
    <button className="link-button login-help" onClick={() => go(next)}>
      {label}
    </button>
  )
  // Another step has other fields: what stays goes to its place in one short move.
  const page = useRef<HTMLDivElement>(null)
  useRowsGlide(page)
  return (
    <div className="login" ref={page}>
      <div className="login-card">
        <div className="login-head">
          <h1>{paired !== null && step === 'start' ? called || 'Vocorum' : step === 'advanced' ? 'Advanced setup' : further ? ADD_HUB : 'Add this device'}</h1>
          <p>{busy ? <WaitLine>{busy}</WaitLine> : (step === 'advanced' ? doubted ? 'Someone may be in between. Compare the fingerprint with the one under Add a device on your other device, or scan the QR code there, which checks it.' : 'Every detail by hand, for a hub the app cannot find or a check of its certificate.' : paired !== null && step === 'start' ? whyOut() ?? new URL(paired).hostname : again ? 'On the hub’s computer, run vocorum pair with a name for this device and --app. Then scan or enter what it shows.' : further ? 'Its owner sends you a link or a code.' : 'Use what you were sent. Or on a device that is signed in, open Settings, Devices, Add a device.')}</p>
        </div>
        {moved && <p className="settings-note" role="status">{moved}</p>}
        {error && (
          <FormError act={error.then === 'advanced' && step !== 'advanced' ? { label: 'Open Advanced setup', run: () => go('advanced') } : undefined}>{error.text}</FormError>
        )}
        {paired !== null && step === 'start' && (
          <>
            <button className="button success wide" disabled={busy !== null} onClick={() => void run('Signing in', signInApp)}>
              Sign in
            </button>
            <div className="login-divider">
              <span>{appCan('two-hubs') ? 'Add this device again' : 'Another hub'}</span>
            </div>
          </>
        )}
        {step === 'start' && (
          <div className="login-choices">
            {canScan() && (
              <button className={`button wide${paired === null ? ' success' : ''}`} disabled={busy !== null} onClick={scan}>
                Scan QR code
              </button>
            )}
            <button className="button wide" disabled={busy !== null} onClick={() => go(appCan('pair-code') ? 'code' : 'advanced')}>
              Enter code
            </button>
          </div>
        )}
        {step === 'code' && (
          <form
            onChange={quieten}
            onSubmit={(e) => {
              e.preventDefault()
              quick()
            }}
          >
            <label className="login-label" htmlFor="pairing-code">
              Code
            </label>
            <PasteField id="pairing-code" className="code-input" value={link ? code : shown} onPaste={pasteCode} onChange={(e) => type(e.target.value)} placeholder="ABC 123" autoComplete="one-time-code" autoCapitalize="characters" spellCheck={false} autoFocus />
            {hub !== null && (
              <>
                <label className="login-label" htmlFor="pairing-hub">
                  Hub
                </label>
                <PasteField id="pairing-hub" className="code-input link" value={hub} onChange={(e) => setHub(e.target.value)} placeholder="Shown under the code" autoComplete="off" autoCapitalize="none" spellCheck={false} />
              </>
            )}
            {add(Boolean(link) || typed.length >= 6)}
          </form>
        )}
        {step === 'advanced' && (
          <form
            className="login-advanced"
            onChange={quieten}
            onSubmit={(e) => {
              e.preventDefault()
              advanced()
            }}
          >
            <label className="login-label" htmlFor="adv-code">
              Code or pairing link
            </label>
            <PasteField id="adv-code" className="code-input link" value={link ? code : shown} onPaste={pasteCode} onChange={(e) => type(e.target.value)} placeholder="ABC 123, or vocorum://pair…" autoComplete="off" autoCapitalize="none" spellCheck={false} />
            {!link && (
              <>
                <label className="login-label" htmlFor="adv-hub">
                  Hub address
                </label>
                <PasteField id="adv-hub" className="code-input link" value={hub ?? ''} onPaste={pasteAddress} onBlur={(e) => place(e.target.value)} onChange={(e) => setHub(e.target.value)} placeholder="Its name or IP address, as on the other device" autoComplete="off" autoCapitalize="none" spellCheck={false} />
                <div className="login-row">
                  <div>
                    <label className="login-label" htmlFor="adv-port">
                      Port
                    </label>
                    <input id="adv-port" className="code-input link" inputMode="numeric" placeholder="Optional" value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, '').slice(0, 5))} />
                  </div>
                  <div>
                    <label className="login-label" htmlFor="adv-http">
                      Setup port
                    </label>
                    <input id="adv-http" className="code-input link" inputMode="numeric" placeholder="Optional" value={httpPort} onChange={(e) => setHttpPort(e.target.value.replace(/\D/g, '').slice(0, 5))} />
                  </div>
                </div>
                <label className="login-label" htmlFor="adv-fp">
                  Certificate fingerprint
                </label>
                <PasteField id="adv-fp" className="code-input link" value={fingerprint} onChange={(e) => setFingerprint(e.target.value)} placeholder="Optional: shown on the hub's setup page" autoComplete="off" autoCapitalize="none" spellCheck={false} />
              </>
            )}
            <label className="login-label" htmlFor="adv-name">
              This device's name
            </label>
            <input id="adv-name" className="code-input link" value={name} onChange={(e) => setName(e.target.value)} placeholder="Leave empty to use its own" maxLength={64} autoComplete="off" />
            {add(Boolean(link || (typed.length >= 6 && (hub ?? '').trim())))}
          </form>
        )}
        {step === 'advanced' ? quiet('Quick setup', 'start') : step === 'code' ? (
          <div className="login-links">
            {quiet('Back', 'start')}
            {appCan('pair-advanced') && quiet('Advanced setup', 'advanced')}
          </div>
        ) : onBack ? (
          <div className="login-links">
            <button className="link-button login-help" disabled={busy !== null} onClick={onBack}>
              Back
            </button>
            {appCan('pair-advanced') && quiet('Advanced setup', 'advanced')}
          </div>
        ) : (
          appCan('pair-advanced') && quiet('Advanced setup', 'advanced')
        )}
        <LeaveFirstScreen busy={busy !== null} />
        {asked && beside && (
          <HubLink link={asked} beside={beside.name} onClose={() => setAsked(null)} add={async (name) => {
            await nameHub(name)
            sessionStorage.setItem(YES_LINK, asked)
            void run(`Adding ${name}`, () => pairApp(asked))
          }} />
        )}
      </div>
    </div>
  )
}
