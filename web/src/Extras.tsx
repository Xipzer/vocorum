// What is possible on this hub beside the agent that answers: each on, or one press with its size, and one press for
// all of it (src/extras.ts). Among the first steps once the first agent has answered, and in Setup and health.

import { useCallback, useEffect, useRef, useState } from 'react'
import { api, type Extra } from './api.ts'
import { useGrows } from './card-grows.ts'
import { Confirm } from './Confirm.tsx'
import { useOpens } from './opens.ts'
import { Fold } from './Fold.tsx'
import { endKept } from './follow.ts'
import { useWhenCut } from './hub-away.ts'
import { Icon, type IconName } from './icons.tsx'
import { lastRead } from './last-read.ts'
import { useSignInAt } from './login.tsx'
import { alertsUnwanted, enablePush, pushSupported } from './notify.ts'
import { PressButton } from './PressButton.tsx'
import { Behind, Feedback, Group, Item, useFeedback, usePageOpen } from './SettingsKit.tsx'
import { store, useStore } from './store.ts'
import { TalkAsk, TalkTerms, useTalkSetup } from './TalkSetup.tsx'

const LOOKS: Record<Extra['id'], { icon: IconName; title: string; press?: string }> = {
  talk: { icon: 'headphones', title: 'Talk' },
  'voice-notes': { icon: 'mic', title: 'Voice notes' },
  alerts: { icon: 'bell', title: 'Alerts' },
  usage: { icon: 'poll', title: 'Usage', press: 'Sign in' },
  backup: { icon: 'archive', title: 'Backup' },
  updates: { icon: 'download', title: 'Updates' },
}
const SPOKEN = new Set(['talk', 'voice-notes'])
const size = (gb: number) => `${gb.toFixed(1)} GB`

// What this hub said last, as this device heard it: where it stood before it stands from the first frame, and is asked again.
const heard = lastRead<Extra[]>('extras')

/** The list has a row for the alerts of this device: they are off, and can be on. */
export const offersAlerts = (d: typeof store.data) =>
  d.state?.hub_owner === true && d.state.features?.includes('extras') === true && d.state.notifications?.push_subscribed !== true && pushSupported() && !alertsUnwanted()

function useExtras() {
  const offered = useStore((d) => d.state?.hub_owner === true && d.state.features?.includes('extras') === true)
  const online = useStore((d) => d.online)
  const alerts = useStore((d) => d.state?.notifications?.push_subscribed === true)
  // Why the system does not let them through here.
  const [refused, setRefused] = useState<string | null>(null)
  const signIn = useSignInAt()
  const talk = useTalkSetup()
  const [rows, set] = useState<Extra[] | null>(() => heard.get()?.value ?? null)
  const setRows = useCallback((said: Extra[]) => { heard.set(said); set(said) }, [])
  const [asking, setAsking] = useState<'talk' | 'all' | null>(null)
  const feedback = useFeedback({ latestOnly: true, target: 'extras' })
  const read = useCallback(() => {
    const viewer = store.viewerGuard()
    return api.extras().then((next) => { if (viewer()) setRows(next) }, () => {})
  }, [setRows])
  // What was broken off goes on by itself too (src/goes-on.ts).
  const loading = rows?.some((r) => r.state === 'loading') === true, waiting = rows?.some((r) => r.state === 'waiting' || r.state === 'failed') === true, talkIs = talk?.now.state
  useEffect(() => {
    if (!offered || !online) return
    void read()
    const timer = loading || waiting ? setInterval(read, loading ? 2000 : 15_000) : undefined
    return () => clearInterval(timer)
  }, [offered, online, loading, waiting, talkIs, read])
  useWhenCut(() => { if (offered) void read() })
  if (!offered || !rows) return null
  // This device's own: the hub knows nothing of what it allows.
  const here: Extra[] = alerts || (pushSupported() && !alertsUnwanted()) ? [{ id: 'alerts', state: alerts ? 'on' : refused ? 'failed' : 'off', line: !alerts && refused ? refused : 'When an agent is done or asks you' }] : []
  const all = [...rows.filter((r) => SPOKEN.has(r.id)), ...here, ...rows.filter((r) => !SPOKEN.has(r.id) && (r.id !== 'usage' || r.state === 'on' || signIn))]
  const missing = all.filter((r) => r.state === 'off' || r.state === 'failed'), can = all.filter((r) => !r.never), one = missing.filter((r) => r.id !== 'usage')
  const gb = one.reduce((sum, r) => sum + (r.gb ?? 0), 0)
  const turnOn = (which: Extra[]) => feedback.run(async () => {
    // A phone asks for its permission only in answer to a tap, so that one goes first.
    if (which.some((r) => r.id === 'alerts')) {
      const said = await enablePush().catch((error: Error) => error.message)
      setRefused(store.data.state?.notifications?.push_subscribed ? null : said)
    }
    const ids = which.filter((r) => r.id !== 'alerts').map((r) => r.id)
    if (ids.length) setRows(await api.turnOn(ids))
  })
  return {
    all, can, missing, gb,
    cancel: (row: Extra) => feedback.run(async () => {
      await (row.id === 'talk' ? api.talkSetup('none') : api.setVoiceNotes(false, row.sound && { sound: true }))
      await read()
    }),
    press: (row: Extra) => (row.id === 'usage' ? signIn?.() : row.id === 'talk' && talk && row.gb ? setAsking('talk') : turnOn([row])),
    // Talk brings programs of others: their licences are agreed to first.
    pressAll: one.length < 2 ? null : () => (one.some((r) => r.id === 'talk') ? setAsking('all') : turnOn(one)),
    under: <>
      <Feedback text={feedback.text} />
      {asking === 'talk' && talk && <TalkAsk setup={talk} onClose={() => { setAsking(null); void read() }} />}
      {asking === 'all' && (
        <Confirm title="Turn on all" line={gb ? `${size(gb)} go to the hub's computer. You can go on meanwhile.` : 'You can go on meanwhile.'} action={gb ? 'Download' : 'Turn on'} onClose={() => setAsking(null)} onConfirm={() => turnOn(one)}>
          <TalkTerms />
        </Confirm>
      )}
    </>,
  }
}

/** How far it has come, one drawing for every page: what is under way is no measure. The words with it say the number. */
const Got = ({ percent = 0 }: { percent?: number }) => <span className="connect-progress" aria-hidden="true"><i style={{ width: `${percent}%` }} /></span>

function ExtraRow({ row, onPress, onCancel }: { row: Extra; onPress: () => unknown; onCancel: () => unknown }) {
  const { icon, title, press = 'Turn on' } = LOOKS[row.id]
  return (
    <div className="extra-row" data-extra={row.id} data-never={row.never}>
      <Icon name={icon} size={20} />
      <span className="welcome-text">
        <b>{title}</b>
        <span role="status">{row.line}{row.gb && row.state !== 'on' ? <span className="extra-size"> · {size(row.gb)}</span> : null}</span>
        {(row.state === 'loading' || row.percent !== undefined) && <Got percent={row.percent} />}
      </span>
      {row.state === 'on' ? <><Icon name="tick" size={20} className="extra-on" /><span className="visually-hidden">On</span></>
        : row.percent !== undefined ? <PressButton className="button" aria-label={`${title}: Cancel`} onPress={async () => { await onCancel() }}>Cancel</PressButton>
        : row.never ? null
        : row.state === 'waiting' ? <Icon name="clock" size={20} />
        : row.state !== 'loading' && <PressButton className="button" aria-label={`${title}: ${press}`} onPress={async () => { await onPress() }}>{row.state === 'failed' ? 'Try again' : press}</PressButton>}
    </div>
  )
}

/** Among the first steps: its head alone, and a press opens it; what he turns on is seen in it, until he goes. Then one line,
 *  and none where it stands `alone`, after those steps. */
export function ExtrasCard({ alone = false, second = false }: { alone?: boolean; /** Another step has the green button. */ second?: boolean }) {
  const extras = useExtras()
  const grows = useGrows<HTMLDivElement>(endKept)
  const { head, all, open: openAll } = useOpens('extras')
  const shown = useRef(false)
  shown.current ||= extras?.can.some((r) => r.state !== 'on') === true
  const open = !!extras && (shown.current || !alone)
  return (
    <Fold open={open} onGrows={endKept}>{open && (!shown.current ? (
      <div className="welcome-step welcome-all-on">
        <span className="welcome-icon"><Icon name="tick" size={20} /></span>
        <span className="welcome-text"><b>Everything is on</b></span>
      </div>
    ) : (
      <div className="welcome-step welcome-extras fold-frame">
        <div ref={head} className="extras-head">
          <span className="welcome-icon"><Icon name="apps" size={20} /></span>
          <button type="button" className="welcome-text" aria-expanded={all} onClick={() => openAll(!all)}>
            <b>Everything it can do</b>
            <span role="status">{extras.missing.length ? [`${extras.missing.length} of ${extras.can.length} not on yet`, extras.gb && size(extras.gb)].filter(Boolean).join(' · ') : extras.can.some((r) => r.state !== 'on') ? 'Getting ready' : 'All on'}</span>
          </button>
          {extras.pressAll && <PressButton className={`button${second ? '' : ' success'}`} onPress={async () => { openAll(true); await extras.pressAll?.() }}>Turn on all</PressButton>}
          <Icon name="chevron" size={16} />
        </div>
        {all && <div className="unfolds"><div ref={grows}>{extras.all.map((row) => <ExtraRow key={row.id} row={row} onPress={() => extras.press(row)} onCancel={() => extras.cancel(row)} />)}</div></div>}
        {extras.under}
      </div>
    ))}</Fold>
  )
}

/** Setup and health: what is not on yet. It asks with the checks and comes with them, or makes its room in one move. */
export function ExtrasGroup({ shown }: { shown: boolean }) {
  const extras = useExtras()
  const kept = useRef(new Set<string>()).current
  for (const r of extras?.can ?? []) if (r.state !== 'on') kept.add(r.id)
  const rows = extras?.all.filter((r) => kept.has(r.id)) ?? []
  const open = shown && !!extras && rows.length > 0
  return (
    <Fold open={open}>{open && (<Group title="Not on yet" action={extras.pressAll && <PressButton className="button success" onPress={async () => { await extras.pressAll?.() }}>Turn on all{extras.gb ? `, ${size(extras.gb)}` : ''}</PressButton>}>
      <div className="settings-list">
        {rows.map((row) => <ExtraRow key={row.id} row={row} onPress={() => extras.press(row)} onCancel={() => extras.cancel(row)} />)}
      </div>
      {extras.under}
    </Group>)}</Fold>
  )
}

/** The same on a page with no room for it: one quiet row, and all of it on the page behind. */
export function ExtrasRow() {
  const extras = useExtras()
  const [open, setOpen] = usePageOpen('extras')
  const kept = useRef(new Set<string>()).current
  for (const r of extras?.can ?? []) if (r.state !== 'on') kept.add(r.id)
  const rows = extras?.all.filter((r) => kept.has(r.id)) ?? []
  if (!extras || !rows.length) return null
  const going = rows.find((r) => r.percent !== undefined)
  return (
    <>
      <Item lead={<Icon name="apps" size={26} />} label="Not on yet" value={going ? `${going.percent ?? 0}%` : extras.missing.length || 'All on'} opens={() => setOpen(true)} />
      {open && (
        <Behind title="Not on yet" onBack={() => setOpen(false)}>
          <Group>
            {rows.map((row) => {
              const { icon, title, press = 'Turn on' } = LOOKS[row.id]
              return (
                <Item key={row.id} lead={<Icon name={icon} size={26} />} label={title} when={row.gb && row.state !== 'on' ? size(row.gb) : undefined} note={row.state === 'loading' ? <><span className="visually-hidden">{row.line}</span><Got percent={row.percent} /></> : row.line}>
                  {row.state === 'on' ? <span className="extra-on"><Icon name="tick" size={20} /><span className="visually-hidden">On</span></span>
                    : row.percent !== undefined ? <PressButton className="button" aria-label={`${title}: Cancel`} onPress={async () => { await extras.cancel(row) }}>Cancel</PressButton>
                    : row.state !== 'loading' && row.state !== 'waiting' && <PressButton className="button" aria-label={`${title}: ${press}`} onPress={async () => { await extras.press(row) }}>{row.state === 'failed' ? 'Try again' : press}</PressButton>}
                </Item>
              )
            })}
          </Group>
          {extras.under}
          {extras.pressAll && <div className="settings-actions end"><PressButton className="button success" onPress={async () => { await extras.pressAll?.() }}>Turn on all{extras.gb ? `, ${size(extras.gb)}` : ''}</PressButton></div>}
        </Behind>
      )}
    </>
  )
}
