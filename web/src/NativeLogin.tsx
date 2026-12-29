// The app's first screen. Quick setup, the default: scan the QR code a signed-in device shows
// (Settings, Devices, Add a device) or type its short code, and the app finds the hub itself.
// Advanced setup, a page of its own and offered when quick setup fails: the hub's address and
// ports, its certificate fingerprint, a code or pairing link, and this device's name. What was
// filled in carries over both ways. A signed-in browser on this same device can also hand its
// sign-in over with one tap: the app pairs from that link by itself.
// The picture says how it stands (first/Stage.tsx): open, being added, added, or that it failed.

import { whyOut } from './signout.ts'
import { useEffect, useRef, useState, type ClipboardEvent } from 'react'
import { haptic } from './haptics.ts'
import { loginError } from './login.ts'
import { ADD_HUB, HubLink, LeaveFirstScreen } from './hubs/Hubs.tsx'
import { hubFailure, hubsReady, nameHub, useHubName, useOtherHubs } from './hubs/hubs.ts'
import { appCan, appInfo, appPlatform, appVersion, canScan, linkAnswered, linkFailure, pairApp, pairAppAdvanced, pairAppByCode, scanQr, signInApp } from './native.ts'
import { canBeCode, hubAddressOf, linkSign, pairLinkOf, usualPort, withPort } from './pair-link.ts'
import { PasteField } from './PasteField.tsx'
import { FormError } from './ErrorNote.tsx'
import { CodeField, PLACES } from './first/CodeField.tsx'
import { Field, First, Head, Row, Rows } from './first/First.tsx'
import { Icon } from './icons.tsx'
import { Splash } from './LoadingRows.tsx'
import { PHONE, useMediaQuery } from './viewport.ts'
import { fits } from './window-fits.ts'
import { NAME } from './keyboard-asks.ts'

type Step = 'start' | 'code' | 'advanced'

const YES_LINK = 'pair-link-yes'
/** How long a code is seen whole before it goes by itself, and at most for one who types slowly: `vocorum pair` prints codes of ten
 *  letters, so his seventh has to come in time. With one more than six it waits for his press. */
const WHOLE_MS = 450, WHOLE_MOST_MS = 2000

// "ABC123", "abc 123" or "ABC-123" all read as ABC123.
const clean = (text: string) => text.toUpperCase().replace(/[^A-Z0-9]/g, '')

// Under fields on a small screen it would come below what he sees.
const inSight = (el: HTMLElement | null) => el?.scrollIntoView({ block: 'nearest' })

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
// `advanced`: the words in Advanced setup itself, where that is no way on. `link`: where a link said where the hub is, not he.
// `own`: from an app that does not look on the computer it is on (missesOwn).
export const FAILURES: Record<string, { text: string; advanced?: string; link?: string; own?: string; then?: 'hub' | 'advanced' | 'code' }> = {
  NO_HUB: { text: 'Your hub was not found. Type the hub name shown under the code.', own: 'Your hub was not found. If it runs on this computer, type localhost, else its name.', then: 'hub' },
  NOT_ON_TAILNET: { text: 'Open Tailscale, sign in with your hub’s account, then try again.' },
  HUB_UNREACHABLE: { text: 'Your hub did not answer. Check that its computer is on and online.', advanced: 'Nothing answered there. Check the address and the setup port.', then: 'advanced' },
  NOT_A_HUB: { text: 'That is not a Vocorum hub. Check the hub name under the code.', advanced: 'That is not a Vocorum hub. Check the address and the setup port.', link: 'That does not lead to a Vocorum hub. Ask for a new link or code.', then: 'hub' },
  NO_NETWORK: { text: 'This device is offline. Connect it, then try again.' },
  NO_CAMERA: { text: 'This device has no camera. Enter the code instead.', then: 'code' },
  CAMERA_DENIED: { text: 'Let Vocorum use the camera in Settings, or enter the code instead.', then: 'code' },
  NOT_VOCORUM: { text: 'That QR code is not from Vocorum. Scan the one you were sent.' },
  CERT_MISMATCH: { text: "The hub's certificate doesn't match. Nothing was sent.", then: 'advanced' },
  NO_CODE: { text: 'That is not a code. Yours is the 6 characters under the QR code.' },
  NOT_AN_ADDRESS: { text: 'That is not a hub name. It is shown under the code.', advanced: "That is not an address. Enter the hub's name or its IP address." },
  HUB_TOO_OLD: { text: 'Your hub is too old for codes. Scan the QR code, or update the hub.' },
}
/** An app up to 0.2.111 does not look for a hub on the computer it is on, and does not find it there by its name. */
const missesOwn = () => appPlatform() !== 'ios' && (appVersion() ?? '').localeCompare('0.2.112', 'en', { numeric: true }) < 0

/** The app's fixed word for what went wrong. It has none where no hub was found, or where what answered did not do as a hub does. */
const wordOf = (text: string) => /^([A-Z_]+): /.exec(text)?.[1] ?? (/hub-not-found/.test(text) ? 'NO_HUB' : /enrolment page answered (?!5)|CA is too large|bad key id/.test(text) ? 'NOT_A_HUB' : undefined)

/** `again`: the hub it was paired with holds another certificate now, so signing in there is not offered. `onBack`: the way back to the card that said so.
 *  `onDone`: he is let in, which may wait for `seen`, until he has seen the line close; true unless it came to nothing. `gone`: what comes next is there. */
export function NativeLogin({ again, onBack, onDone, gone, onGone }: { again?: boolean; onBack?: () => void; onDone: (seen: Promise<unknown>) => Promise<true | void>; gone?: boolean; onGone?: () => void }) {
  // What the app says of itself comes before the first step is drawn: until then the loading mark stands.
  const [known, setKnown] = useState(false)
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
  const [added, setAdded] = useState(false)
  const [error, setError] = useState<{ text: string; then?: 'hub' | 'advanced' | 'code'; raw?: string } | null>(null)
  // What he pressed came to nothing, by the code itself or on the way there. It is said until he types or presses again.
  const [failed, setFailed] = useState<'code' | 'way' | null>(null)
  // The last try ended because the hub's certificate was not the one it should be.
  const [doubted, setDoubted] = useState(false)
  // What the app did with a paste, until he goes on.
  const [moved, setMoved] = useState<string | null>(null)
  const handed = useRef<string | null>(null)
  // Opened by a link, with no step before it.
  const [byLink, setByLink] = useState(false)
  // This place among the app's hubs. `new`: a further one, with nothing added to it yet.
  const [place, setPlace] = useState<{ new: boolean; others: number } | null>(null)
  const further = Boolean(place?.new && place.others)
  const called = useHubName(), others = useOtherHubs(), beside = others.find((h) => h.own) ?? others[0]
  const [asked, setAsked] = useState<string | null>(null)
  // More than one hub answered: what to call each, and where it is. The code went to none of them.
  const [hubs, setHubs] = useState<Array<[name: string, at: string]> | null>(null)
  // The one he pressed stands in the field by the name he pressed, and is found where it answered.
  const picked = useRef<[name: string, at: string] | null>(null)
  const where = (text: string) => (picked.current?.[0] === text.trim() ? picked.current[1] : text)
  // A code was typed in quick setup and nothing was sent since the start: its last letter sends it. Once.
  const [sends, setSends] = useState(true), [fresh, setFresh] = useState(false)
  const pace = useRef({ at: 0, slowest: 0 })
  const quieten = () => (setError(null), setMoved(null), setHubs(null), setFailed(null))
  // What went wrong, from the app's 'WORD: message' or the hub's own words, as its sentence and fix.
  // `typed`: a code went out, to the hub he had named if any. A link says itself where its hub is.
  const fail = (text: string, typed?: { to: string | null }) => {
    const kind = wordOf(text), known = kind ? FAILURES[kind] : undefined, ofHubs = kind && hubFailure(text, '')
    setDoubted(kind === 'CERT_MISMATCH')
    setByLink(false)
    if (kind === 'WHICH_HUB') return setHubs(text.split('\n').slice(1).map((line) => line.split('\t') as [string, string]))
    if (text === 'cancelled') return
    // The app says this word of all that a hub refuses; the code is not to blame for each.
    setFailed(kind === 'BAD_CODE' && /pairing code|code is too short/i.test(text) ? 'code' : 'way')
    haptic('error')
    const said = loginError(kind ? text.slice(kind.length + 2) : text, 'That did not work. Try again.')
    if (ofHubs) setError({ text: ofHubs })
    else if (kind === 'BAD_CODE') {
      // The app chose the hub: with two on his network it may have been the other one.
      const which = step === 'code' && typed && !typed.to?.trim() && /unknown pairing code/i.test(text)
      setError({ text: which ? 'That code is not right. Check it, or name the hub it is from.' : said })
      if (which) setHub('')
    }
    else if (known) {
      const other = !typed ? known.link : step === 'advanced' ? known.advanced : missesOwn() && known.own
      setError(other ? { text: other } : known)
      if (known.then === 'hub' && typed) setHub((h) => h ?? '')
    } else setError({ text: said, then: 'advanced', raw: text })
  }
  const run = async (doing: string, fn: () => Promise<void>, typed?: { to: string | null }) => {
    // A phone's keyboard makes room for the picture. With a mouse he types on where he was if it comes to nothing.
    if (fits('(pointer: coarse)')) (document.activeElement as HTMLElement | null)?.blur()
    setBusy(doing)
    setSends(false)
    quieten()
    try {
      await fn()
      setAdded(true)
    } catch (e) {
      setBusy(null)
      // As the app said it: fail() reads its WORD first, then puts the rest in plain words.
      fail(e instanceof Error ? e.message : String(e), typed)
    }
  }
  const enter = async (seen: Promise<unknown>) => {
    haptic('success')
    if (await onDone(seen)) return
    setAdded(false)
    setBusy(null)
  }
  useEffect(() => {
    let opening = true
    // The app has said how the link it pairs from came out: an answer from before that is old.
    let over = false
    const load = async () => {
      const [i] = await Promise.all([appInfo().catch(() => null), hubsReady.catch(() => {})])
      const first = opening
      opening = false
      setKnown(true)
      if (!i) return
      setPaired(i.paired && !again ? (i.origin ?? '') : null)
      setPlace(i.place ?? null)
      // Opened by a link, the app may have started pairing before this page listened.
      if (i.pairing && !over) (setBusy(`Adding this device to ${i.pairing}`), setByLink(first))
      // Or it had come to nothing by then, with nobody here to hear it: the app kept why.
      if (first) void linkFailure().then((why) => { if (why) fail(why) })
      // A link opened here (a browser on this device handing over): with no hub yet this screen
      // pairs from it at once; with one, it waits in Advanced setup to be chosen.
      const pending = i.pendingLink
      if (!pending || handed.current === pending) return
      handed.current = pending
      setCode(pending)
      if (i.paired) setStep('advanced')
      // Without a question only while the app has no hub at all, or where he said yes to this link before: the name was
      // given with it. His yes is for that link alone, also when it came to nothing.
      else if (i.place?.others && (!i.place.named || (sessionStorage.getItem(YES_LINK) ?? linkSign(pending)) !== linkSign(pending))) setAsked(pending)
      else (sessionStorage.setItem(YES_LINK, linkSign(pending)), setByLink(first), void run(`Adding this device to ${hubOf(pending) ?? 'your hub'}`, () => pairApp(pending)))
    }
    void load()
    // A link opened while the app has no hub: the app pairs from it at once and reports here.
    const pairing = (e: Event) => ((over = false), quieten(), setBusy(`Adding this device to ${String((e as CustomEvent).detail ?? 'your hub')}`))
    const done = () => ((over = true), setAdded(true))
    // Heard, so the app need not keep it for the next page.
    const failed = (e: Event) => ((over = true), void linkFailure(), setBusy(null), fail(String((e as CustomEvent).detail ?? 'That did not work. Try again.')))
    const events: Array<[string, (e: Event) => void]> = [['vocorum-pair-link', () => void load()], ['vocorum-pairing', pairing], ['vocorum-paired', done], ['vocorum-pair-failed', failed]]
    for (const [event, fn] of events) window.addEventListener(event, fn)
    return () => {
      for (const [event, fn] of events) window.removeEventListener(event, fn)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // How signing in goes a phone says under the name, and a computer beside it: that side would stand empty.
  const phone = useMediaQuery(PHONE)
  // The camera lies over it all: nothing is being added until it has read a code.
  const [scanning, setScanning] = useState(false)
  const scan = async () => {
    quieten()
    setScanning(true)
    const text = await scanQr().catch((e) => (e instanceof Error ? e : new Error(String(e))))
    setScanning(false)
    if (text === null) return
    if (text instanceof Error) return fail(text.message)
    const found = pairLinkOf(text)
    if (!found) return fail(`NOT_VOCORUM: ${text}`)
    setCode(found)
    void run('Adding this device', () => pairApp(found))
  }
  const link = pairLinkOf(code)
  const typed = link ? '' : clean(code)
  const shown = typed.length > 3 && typed.length <= 6 ? `${typed.slice(0, 3)} ${typed.slice(3)}` : typed
  const type = (text: string) => {
    const at = performance.now()
    pace.current = { at, slowest: typed ? Math.max(pace.current.slowest, at - pace.current.at) : 0 }
    setCode(pairLinkOf(text) ? text.trim() : clean(text).slice(0, 10))
    setFresh(step === 'code')
  }
  // The address and the ports as they are with this text for the address: a port in it goes to its own field, where he sees it.
  // http:// is the setup page's. Without either word it is the port the app talks on, unless it is known as a setup port. One given
  // in quick setup, whose one field takes both, is the setup port unless it is known as the other.
  const placed = (text: string, quick = false) => {
    const at = hubAddressOf(text)
    if (!at) return null
    const setup = at.web === 'http' || (!at.web && (at.port === httpPort || usualPort(at.port ?? '') === 'setup' || (quick && at.port !== port && usualPort(at.port ?? '') !== 'app')))
    return { hub: at.host, port: (!setup && at.port) || port, httpPort: (setup && at.port) || httpPort, code: at.code }
  }
  const fill = (text: string, quick = false) => {
    const at = placed(text, quick)
    if (!at) return false
    setHub(at.hub)
    setPort(at.port)
    setHttpPort(at.httpPort)
    if (at.code) type(at.code)
    return true
  }
  const pasteAddress = (e: ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData('text/plain'), at = hubAddressOf(text)
    // A link says where the hub is as well: wherever he pastes it, it is what goes, and no field for the hub stands beside it.
    if (pairLinkOf(text)) (type(text), e.currentTarget.form?.querySelector('input')?.focus())
    // Quick setup has one field for the place, with the port in it.
    else if (step === 'advanced' && (at?.port || at?.web)) fill(text)
    else return
    e.preventDefault()
    quieten()
  }
  // What can be no code never becomes one by its letters: an address goes to its field, and of anything else he is told.
  const pasteCode = (e: ClipboardEvent) => {
    const text = e.clipboardData.getData('text/plain')
    if (!text.trim() || pairLinkOf(text) || canBeCode(text)) return
    e.preventDefault()
    quieten()
    const at = /^\s*https?:/i.test(text) ? hubAddressOf(text) : null
    if (!at) return setError(FAILURES['NO_CODE']!)
    fill(text)
    // Quick setup has one field for the place, with the port in it.
    if (step !== 'advanced') setHub(withPort(at.host, at.port))
    if (!at.code) setMoved(`That was your hub's address, now under ${step === 'advanced' ? 'Hub address' : 'Hub'}. The code is the 6 characters under the QR code.`)
  }
  const go = (next: Step) => {
    quieten()
    setFresh(false)
    setStep(next)
    // An empty field for the hub belongs to what went wrong there, and that is over.
    if (!hub?.trim()) return setHub(null)
    if (next === 'advanced') fill(where(hub), true)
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
      fill(to)
      await pairAppAdvanced({ address: at.hub, port: Number(at.port) || null, httpPort: Number(at.httpPort) || null, fingerprint: fingerprint.replace(/[^0-9a-fA-F]/g, '').toLowerCase() || null, code: typed, name: name.trim() || null })
    }, link ? undefined : { to })
  const quick = (to = where(hub ?? '').trim() || null) =>
    void run('Adding this device', async () => {
      if (link) return void (await pairApp(link))
      if (to && !hubAddressOf(to)) throw new Error('NOT_AN_ADDRESS: ')
      await pairAppByCode(typed, to)
    }, link ? undefined : { to })
  const whole = step === 'code' && fresh && sends && !again && hub === null && busy === null && typed.length === PLACES
  useEffect(() => {
    if (!whole) return
    const goes = setTimeout(() => quick(), Math.min(WHOLE_MOST_MS, Math.max(WHOLE_MS, 2 * pace.current.slowest)))
    return () => clearTimeout(goes)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [whole, typed])
  if (!known) return <Splash />
  const add = (can: boolean) =>
    hubs ? (
      <div ref={inSight}>
        <p className="settings-note" role="status">More than one hub answered. Which one is your code from?</p>
        <Rows>
          {hubs.map(([called, at]) => (
            <Row key={at} icon="join" onClick={() => (step === 'advanced' ? (setHub(at), advanced(at)) : (picked.current = [called, at], setHub(called), quick(at)))}><bdi>{called}</bdi></Row>
          ))}
        </Rows>
      </div>
    ) : (
      <div className="first-foot" data-rides>
        <button className="button success wide" disabled={busy !== null || !can}>
          Add this device
        </button>
      </div>
    )
  const signIn = paired !== null && step === 'start', scans = canScan(), still = busy !== null || scanning
  // A page of fields goes for it as well: the picture has its room, on a phone it had none.
  const now = added ? 'Connected' : busy, alone = byLink || (step === 'advanced' && now !== null)
  const enterCode = () => go(appCan('pair-code') ? 'code' : 'advanced')
  return (
    <First
      state={added ? 'added' : busy ? 'adding' : failed ? 'failed' : 'open'}
      name={signIn ? <h1 dir="auto">{called || 'Vocorum'}</h1> : undefined}
      line={signIn ? (phone && now) || (whyOut() ?? new URL(paired).hostname) : undefined}
      named={step === 'start' && !alone}
      alone={alone}
      back={step !== 'start' ? () => go('start') : onBack}
      title={step === 'advanced' && !alone ? 'Advanced setup' : undefined}
      onAdded={(seen) => void enter(seen)}
      gone={gone}
      onGone={onGone}
      over={asked && beside && (
        <HubLink link={asked} beside={beside.name} onClose={() => { void linkAnswered(asked); setAsked(null) }} add={async (name) => {
          await nameHub(name)
          sessionStorage.setItem(YES_LINK, linkSign(asked))
          void run(`Adding ${name}`, () => pairApp(asked))
        }} />
      )}
    >
      {step === 'advanced' && !alone ? (moved || doubted) && (
        <Head key="page">
          {moved ? <p role="status">{moved}</p> : <p className="first-doubt"><Icon name="warn" size={18} />Something else may be answering. Compare the fingerprint with the one under Add a device on your other device, or scan the QR code there, which checks it.</p>}
        </Head>
      ) : (!signIn || (now && !phone)) && (
        <Head title={now ?? (further ? ADD_HUB : 'Add this device')} over={signIn && !alone} done={added}>
          {!alone && !signIn && (moved ? <p role="status">{moved}</p> : <p>{again ? <>On the hub’s computer run <code>vocorum pair my-device --app</code>, then scan or enter what it shows.</> : further ? 'Its owner sends you a link or a code.' : 'Use the code you were sent, or find one in Settings, Devices on your other device.'}</p>)}
        </Head>
      )}
      {error && (
        <FormError detail={error.raw} act={error.then === 'advanced' && step !== 'advanced' ? { label: 'Open Advanced setup', run: () => go('advanced') } : undefined}>{error.text}</FormError>
      )}
      {step === 'start' && !alone && (
        <div className="first-choices">
          {signIn && (
            <button className="button success wide" disabled={still} onClick={() => void run('Signing in', signInApp)}>
              Sign in
            </button>
          )}
          {!signIn && (scans ? (
            <button className="button success wide" disabled={still} onClick={() => void scan()}>
              <Icon name="qr" size={18} />Scan QR Code
            </button>
          ) : (
            <button className="button success wide" disabled={still} onClick={enterCode}>
              <Icon name="passcode" size={18} />Enter code
            </button>
          ))}
          {(signIn || scans || appCan('pair-advanced')) && (
            <Rows title={signIn ? appCan('two-hubs') ? 'Add this device again' : 'Another hub' : undefined}>
              {signIn && scans && <Row icon="qr" disabled={still} onClick={() => void scan()}>Scan QR Code</Row>}
              {(signIn || scans) && <Row icon="passcode" disabled={still} onClick={enterCode}>Enter code</Row>}
              {appCan('pair-advanced') && <Row icon="filter" disabled={still} onClick={() => go('advanced')}>Advanced setup</Row>}
            </Rows>
          )}
          {place && <LeaveFirstScreen fresh={place.new} busy={still} />}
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
          <CodeField code={typed} bad={failed === 'code'} aria-label="Code" id="pairing-code" readOnly={busy !== null} value={link ? code : shown} onPaste={pasteCode} onChange={(e) => type(e.target.value)} placeholder="ABC 123" autoComplete="one-time-code" autoCapitalize="characters" autoFocus />
          {hub !== null && !link && (
            <Rows>
              <Field label="Hub" htmlFor="pairing-hub">
                <PasteField id="pairing-hub" value={hub} onPaste={pasteAddress} onChange={(e) => setHub(e.target.value)} placeholder="Shown under the code" autoComplete="off" autoCapitalize="none" autoFocus={!hub && !fits('(pointer: coarse)')} />
              </Field>
            </Rows>
          )}
          {add(Boolean(link) || typed.length >= PLACES)}
        </form>
      )}
      {step === 'advanced' && !alone && (
        <form
          onChange={quieten}
          onSubmit={(e) => {
            e.preventDefault()
            advanced()
          }}
        >
          <Rows>
            <Field label="Code or pairing link" htmlFor="adv-code">
              <PasteField id="adv-code" value={link ? code : shown} onPaste={pasteCode} onChange={(e) => type(e.target.value)} placeholder="ABC 123, or vocorum://pair…" autoComplete="off" autoCapitalize="none" />
            </Field>
            {!link && (
              <Field label="Hub address" htmlFor="adv-hub">
                <PasteField id="adv-hub" value={hub ?? ''} onPaste={pasteAddress} onBlur={(e) => fill(e.target.value)} onChange={(e) => setHub(e.target.value)} placeholder="Its name or IP address" autoComplete="off" autoCapitalize="none" />
              </Field>
            )}
          </Rows>
          <Rows title="Optional">
            {!link && (
              <>
                <div className="first-two">
                  <Field label="Port" htmlFor="adv-port">
                    <input id="adv-port" inputMode="numeric" placeholder="Automatic" value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, '').slice(0, 5))} />
                  </Field>
                  <Field label="Setup port" htmlFor="adv-http">
                    <input id="adv-http" inputMode="numeric" placeholder="Automatic" value={httpPort} onChange={(e) => setHttpPort(e.target.value.replace(/\D/g, '').slice(0, 5))} />
                  </Field>
                </div>
                <Field label="Certificate fingerprint" htmlFor="adv-fp">
                  <PasteField id="adv-fp" value={fingerprint} onChange={(e) => setFingerprint(e.target.value)} placeholder="On the hub's setup page" autoComplete="off" autoCapitalize="none" />
                </Field>
              </>
            )}
            <Field label="This device's name" htmlFor="adv-name">
              <input dir="auto" {...NAME} id="adv-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Its own name" maxLength={64} autoComplete="off" />
            </Field>
          </Rows>
          {add(Boolean(link || (typed.length >= PLACES && (hub ?? '').trim())))}
        </form>
      )}
    </First>
  )
}
