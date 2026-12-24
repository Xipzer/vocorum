// Setup and health, Talk: hearing the agent and speaking to it (src/talk-setup.ts), in one of two strengths or not at
// all. The hub looked at its computer and says what each costs there, which it recommends and why one cannot run.

import { useEffect, useRef, useState } from 'react'
import { api, type TalkSetup as Setup, type TalkStrength } from './api.ts'
import { refused, useWhenBack } from './known.ts'
import { Confirm, Feedback, Group, Radios, useFeedback } from './SettingsKit.tsx'
import { hubAway } from './writes.ts'

type Choice = TalkStrength | 'none'
const NAME = { best: 'Best', light: 'Light' }
const GOOD = { best: 'Hears you sooner, and its voice begins at once.', light: 'Runs without a graphics card. Its voice begins a little later.' }

/** What the hub says of Talk, read again while it loads; null before its first answer and on a hub without it. */
export function useTalkSetup() {
  const [now, setNow] = useState<Setup | null>(null)
  const [lost, setLost] = useState(false)
  const [again, setAgain] = useState<number | null>(0)
  const open = useRef(true)
  const loading = now?.state === 'loading'
  useEffect(() => {
    open.current = true
    // Refused, or a hub without it: no row. Once it was there, no answer is said.
    const read = () => api.talkSetup().then((said) => { if (open.current) { setNow(said); setLost(false) } }, (e) => { if (open.current) { setLost(true); if (refused(e)) setAgain(null) } })
    void read()
    const timer = loading ? setInterval(read, 2000) : undefined
    return () => { open.current = false; clearInterval(timer) }
  }, [loading, again])
  useWhenBack(lost && again !== null, () => setAgain((n) => (n ?? 0) + 1))
  if (!now) return null
  const { strength, state, percent = 0, why } = now
  return {
    now,
    /** It can run there, in one strength at least. */
    possible: now.options.some((o) => o.off === null),
    /** While it loads. */
    percent: loading ? percent : null,
    line: lost ? "The hub doesn't answer." : loading ? `Getting ${strength ? NAME[strength] : 'it'} ready, ${percent}%. You can go on meanwhile.` : state === 'failed' ? `Not working: ${why}` : state === 'on' ? why ?? 'On. Press the headphones in a thread.' : 'Off. Speak to a thread, and hear its answers.',
    async choose(to: Choice) {
      // Not known whether it was made: the hub says which it is.
      const said = await api.talkSetup(to).catch((e) => { if (hubAway(e) && open.current) setAgain((n) => (n ?? 0) + 1); throw e })
      if (open.current) setNow(said)
    },
  }
}

export function TalkSetup() {
  const setup = useTalkSetup()
  return setup && <Group title="Talk" note={setup.line}><TalkChoice setup={setup} /></Group>
}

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
  return (
    <>
      <Radios<Choice>
        name="talk-setup"
        label="Talk"
        value={asked ?? sent ?? now.strength ?? (now.by_hand ? null : 'none')}
        saving={sent !== null}
        onChange={(to) => (to === 'none' || of(to).download_gb === 0 ? void pick(to) : setAsked(to))}
        options={[
          ...(['best', 'light'] as const).map((id) => {
            const { recommended, off, download_gb, memory_gb } = of(id)
            return { id, label: recommended ? `${NAME[id]} (recommended)` : NAME[id], off, note: `${GOOD[id]} ${download_gb ? `${gb(download_gb)} download, ` : ''}${gb(memory_gb)} of memory${id === 'best' ? ' on the NVIDIA card' : ''}.` }
          }),
          { id: 'none' as const, label: 'Off', off: now.by_hand ? of('light').off : null },
        ]}
      />
      {asked && <Confirm text={`${NAME[asked]} downloads ${gb(of(asked).download_gb)} to the hub's computer.`} action="Download" primary onConfirm={() => void pick(asked)} onCancel={() => setAsked(null)}><small>By going on you accept the <a href="https://github.com/Xipzer/vocorum/blob/main/docs/talk.md#whose-work-it-runs-on" target="_blank" rel="noreferrer noopener">licences of its makers</a>.</small></Confirm>}
      <Feedback text={feedback.text} />
    </>
  )
}
