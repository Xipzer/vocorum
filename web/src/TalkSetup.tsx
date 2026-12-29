// Setup and health, Talk: hearing the agent and speaking to it (src/talk-setup.ts), in one of two strengths or not at
// all, and in whose voice. The hub looked at its computer and says what each strength costs there, which it recommends
// and why one cannot run.

import { useEffect, useRef, useState } from 'react'
import { VOICES } from '../../src/talk/voices.ts'
import { api, type TalkSetup as Setup, type TalkStrength } from './api.ts'
import { useWhenCut } from './hub-away.ts'
import { refused, useWhenBack } from './known.ts'
import { lastRead } from './last-read.ts'
import { Icon } from './icons.tsx'
import { Behind, Feedback, Group, Item, Radios, useFeedback, usePageOpen } from './SettingsKit.tsx'
import { Confirm } from './Confirm.tsx'
import { SendMark } from './SendMark.tsx'
import { useSoundWaits } from './sound-waits.ts'
import { store, useStore } from './store.ts'
import { playingFile } from './VoiceMini.tsx'
import { hubAway } from './writes.ts'

type Choice = TalkStrength | 'none'
const NAME = { best: 'Best', light: 'Light' }
const GOOD = { best: 'Faster.', light: 'Needs no graphics card.' }

// What this hub said last, as this device heard it: where it stood before it stands from the first frame, and is asked again.
const heard = lastRead<Setup>('talk-setup')
/** What the hub says of Talk, read again while it loads, and once it stopped, as most goes on by itself; null before its first answer and on a hub without it. */
export function useTalkSetup() {
  const [now, set] = useState<Setup | null>(() => heard.get()?.value ?? null)
  const setNow = (said: Setup) => { heard.set(said); set(said) }
  const [lost, setLost] = useState(false)
  const [again, setAgain] = useState<number | null>(0)
  const open = useRef(true)
  const loading = now?.state === 'loading', stopped = now?.state === 'failed'
  useEffect(() => {
    open.current = true
    // Refused, or a hub without it: no row. Once it was there, no answer is said.
    const read = () => api.talkSetup().then((said) => { if (open.current) { setNow(said); setLost(false) } }, (e) => { if (open.current) { setLost(true); if (refused(e)) setAgain(null) } })
    void read()
    const timer = loading || stopped ? setInterval(read, loading ? 2000 : 5000) : undefined
    return () => { open.current = false; clearInterval(timer) }
  }, [loading, stopped, again])
  useWhenBack(lost && again !== null, () => setAgain((n) => (n ?? 0) + 1))
  useWhenCut(() => setAgain((n) => n === null ? n : n + 1))
  if (!now) return null
  const { strength, state, percent = 0, why } = now
  // Not known whether it was made: the hub says which it is.
  const change = async (made: Promise<Setup>) => {
    const said = await made.catch((e) => { if (hubAway(e) && open.current) setAgain((n) => (n ?? 0) + 1); throw e })
    if (open.current) setNow(said)
  }
  return {
    now,
    /** It can run there, in one strength at least. */
    possible: now.options.some((o) => o.off === null),
    /** While it loads. */
    percent: loading ? percent : null,
    line: lost ? "The hub doesn't answer." : loading ? `Getting it ready, ${percent}%. You can go on meanwhile.` : state === 'failed' ? (now.waits ? why! : `Not working: ${why}`) : state === 'on' ? why ?? 'On. Press the headphones at the top of a thread.' : 'Off. Speak to a thread, and hear its answers.',
    choose: (to: Choice) => change(api.talkSetup(to)),
    chooseVoice: (id: string) => change(api.talkVoice(id)),
  }
}

/** Never on, and it can be, or only the room for it is missing: it stands among what is not on yet (Extras.tsx). */
const offered = (now: Setup) => now.state === 'none' && !now.unwanted && now.options.some((o) => o.off === null || /GB are free\.$/.test(o.off))

export function TalkSetup({ titled = true }: { /** The page is not called so itself. */ titled?: boolean }) {
  const setup = useTalkSetup()
  const listed = useStore((d) => d.state?.features?.includes('extras') === true)
  // A hub that can run neither, for the same reason: it is said once, with nothing to choose.
  const [best, light] = setup?.now.options ?? [], never = setup?.now.state === 'none' && best?.off && best.off === light?.off ? best.off : null
  return setup && !(listed && offered(setup.now)) && (
    <>
      <Group title={titled ? 'Talk' : undefined} note={never ?? setup.line}>{!setup.now.by_hand && !never && <TalkChoice setup={setup} />}</Group>
      {setup.now.voice && <Group title="Talk voice"><VoiceChoice now={setup.now.voice} choose={setup.chooseVoice} /></Group>}
    </>
  )
}

/** The same on a page with no room for it: one quiet row, and the choices on the page behind. */
export function TalkRow() {
  const setup = useTalkSetup()
  const [open, setOpen] = usePageOpen('talk')
  const listed = useStore((d) => d.state?.features?.includes('extras') === true)
  if (!setup || (listed && offered(setup.now))) return null
  const { state, strength } = setup.now
  return (
    <>
      <Item lead={<Icon name="headphones" size={26} />} label="Talk" value={setup.percent !== null ? `${setup.percent}%` : state === 'failed' ? (setup.now.waits ? 'Waiting' : 'Not working') : strength ? NAME[strength] : 'Off'} opens={() => setOpen(true)} />
      {open && <Behind title="Talk" onBack={() => setOpen(false)}><TalkSetup titled={false} /></Behind>}
    </>
  )
}

const sampleOf = (id: string) => new URL(`./talk-voices/${id}.mp3`, import.meta.url).href

/** Whose voice answers him. Each says a sentence when asked to, one at a time. */
function VoiceChoice({ now, choose }: { now: string; choose: (id: string) => Promise<void> }) {
  const feedback = useFeedback({ latestOnly: true, target: 'talk-voice' })
  const [saving, setSaving] = useState(false)
  const [says, setSays] = useState<string | null>(null)
  const unheard = useFeedback({ latestOnly: true })
  const player = useRef<HTMLAudioElement>(null)
  const waits = useSoundWaits(player, says !== null)
  // Here before he presses: Safari plays only what is there at the press, and nothing from a server that sends no ranges.
  const samples = useRef(new Map<string, string>())
  const left = useRef<AbortController>(null)
  const load = async (id: string) => {
    const { signal } = left.current!
    const sound = await fetch(sampleOf(id), { signal }).then((r) => (r.ok ? r.arrayBuffer() : null)).catch(() => null)
    if (sound && !signal.aborted && !samples.current.has(id)) samples.current.set(id, URL.createObjectURL(new Blob([sound], { type: 'audio/mpeg' })))
  }
  useEffect(() => {
    const kept = samples.current, el = player.current, stop = (left.current = new AbortController())
    for (const { id } of VOICES) void load(id)
    return () => {
      stop.abort()
      el?.pause()
      for (const url of kept.values()) URL.revokeObjectURL(url)
      kept.clear()
    }
  }, [])
  const hear = (id: string, name: string) => {
    const el = player.current!
    if (says === id) return el.pause()
    el.src = samples.current.get(id) ?? sampleOf(id)
    playingFile(el)
    setSays(id)
    void unheard.run(() => el.play().catch((e: unknown) => {
      // Stopped, or another is heard instead.
      if ((e as Error).name === 'AbortError') return
      setSays((was) => (was === id ? null : was))
      if (!samples.current.has(id)) void load(id)
      throw new Error(`${name} could not be played. Try again.`)
    }))
  }
  const pick = async (id: string) => {
    setSaving(true)
    await feedback.run(() => choose(id))
    setSaving(false)
  }
  return (
    <>
      <Radios
        name="talk-voice"
        label="Talk voice"
        value={now}
        saving={saving}
        onChange={pick}
        options={VOICES.map(({ id, name, sex }) => ({
          id,
          label: `${name} (${sex})`,
          action: <button type="button" className="icon-button settings-radio-action" aria-label={says === id ? `Stop ${name}` : `Hear ${name}`} aria-busy={(waits && says === id) || undefined} onClick={() => hear(id, name)}>{waits && says === id ? <SendMark size={20} done={false} /> : <Icon name={says === id ? 'stop' : 'play'} />}</button>,
        }))}
      />
      <audio ref={player} onPause={() => setSays(null)} onEnded={() => setSays(null)} />
      <Feedback text={unheard.text} />
      <Feedback text={feedback.text} />
    </>
  )
}

/** Turned on with one press, in the strength that suits the hub's computer: which one it is matters to nobody who has not heard it
 *  yet, and is changed in Setup and health. */
export function TalkAsk({ setup: { now, choose }, onClose }: { setup: NonNullable<ReturnType<typeof useTalkSetup>>; onClose: () => void }) {
  const best = now.options.find((o) => o.id === now.strength && o.off === null) ?? now.options.find((o) => o.recommended && o.off === null) ?? now.options.find((o) => o.off === null)
  const [wrong, setWrong] = useState<string | null>(null)
  if (!best) return null
  const gb = best.download_gb
  return (
    <Confirm title="Talk" action={gb ? 'Download' : 'Turn on'} wrong={wrong} onClose={onClose} onConfirm={() => { setWrong(null); return choose(best.id).catch((e: Error) => { setWrong(e.message); return false }) }}>
      <p>Speak to a thread, and hear its answers.{gb ? ` ${gb.toFixed(1)} GB go to the hub's computer.` : ''}</p>
      <TalkTerms />
    </Confirm>
  )
}

export const TalkTerms = () => <small>By going on you accept the <a href="https://github.com/Xipzer/vocorum/blob/main/docs/talk.md#whose-work-it-runs-on" target="_blank" rel="noreferrer noopener">licences of its makers</a>.</small>

/** The two strengths and Off, with the question before a download. */
export function TalkChoice({ setup: { now, choose } }: { setup: NonNullable<ReturnType<typeof useTalkSetup>> }) {
  const [asked, setAsked] = useState<TalkStrength | null>(null)
  // What is on its way to the hub, also the one he was asked about first.
  const [sent, setSent] = useState<Choice | null>(null)
  const feedback = useFeedback({ latestOnly: true, target: 'talk-setup' })
  const pick = async (to: Choice) => {
    setAsked(null)
    setSent(to)
    await feedback.run(() => choose(to))
    setSent(null)
  }
  const of = (id: TalkStrength) => now.options.find((o) => o.id === id)!
  const gb = (n: number) => `${n.toFixed(1)} GB`
  const ask = (to: TalkStrength) => (of(to).download_gb === 0 ? void pick(to) : setAsked(to))
  // What he has already, to be set up once more: its button is picked, and cannot be picked again.
  const again = !asked && !sent && now.strength && !of(now.strength).off && ((now.state === 'failed' && !now.waits) || (now.state === 'on' && of(now.strength).download_gb > 0)) ? now.strength : null
  return (
    <>
      <Radios<Choice>
        name="talk-setup"
        label="Talk"
        value={asked ?? sent ?? now.strength ?? 'none'}
        saving={sent !== null}
        onChange={(to) => (to === 'none' ? void pick(to) : ask(to))}
        options={[
          ...(['best', 'light'] as const).map((id) => {
            const { recommended, off, memory_gb, card_gb } = of(id)
            return { id, label: recommended ? `${NAME[id]} (recommended)` : NAME[id], off, note: `${GOOD[id]} ${card_gb ? `${card_gb} GB of the card, ` : ''}${memory_gb} GB of memory.` }
          }),
          { id: 'none' as const, label: 'Off', off: null },
        ]}
      />
      {again && (
        <Item label={now.state === 'failed' ? `${NAME[again]} is not working` : 'Its voice can run on the card too'} note={now.state === 'failed' ? undefined : 'It then answers sooner.'}>
          <button className="button" onClick={() => ask(again)}>{of(again).download_gb ? 'Download' : 'Try again'}</button>
        </Item>
      )}
      {asked && <Confirm title={`${NAME[asked]}?`} line={`It downloads ${gb(of(asked).download_gb)} to the hub's computer.`} action="Download" onConfirm={() => void pick(asked)} onClose={() => setAsked(null)}><TalkTerms /></Confirm>}
      <Feedback text={feedback.text} />
    </>
  )
}
