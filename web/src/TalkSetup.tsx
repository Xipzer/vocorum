// Setup and health, Talk: hearing the agent and speaking to it (src/talk-setup.ts), in one of two strengths or not at
// all. The hub looked at its computer and says what each costs there, which it recommends and why one cannot run.

import { useEffect, useRef, useState } from 'react'
import { api, type TalkSetup as Setup, type TalkStrength } from './api.ts'
import { Confirm, Feedback, Group, Radios, useFeedback } from './SettingsKit.tsx'

type Choice = TalkStrength | 'none'
const NAME = { best: 'Best', light: 'Light' }
const GOOD = { best: 'Hears you sooner, and its voice begins at once.', light: 'Runs on any computer from about 2013. Its voice begins a little later.' }

export function TalkSetup() {
  const [now, setNow] = useState<Setup | null>(null)
  const [lost, setLost] = useState(false)
  const [asked, setAsked] = useState<TalkStrength | null>(null)
  const [saving, setSaving] = useState(false)
  const open = useRef(true)
  const feedback = useFeedback({ latestOnly: true, target: 'talk-setup' })
  const loading = now?.state === 'loading'
  useEffect(() => {
    open.current = true
    // Refused, or a hub without it: no row. Once it was there, no answer is said.
    const read = () => api.talkSetup().then((said) => { if (open.current) { setNow(said); setLost(false) } }, () => { if (open.current) setLost(true) })
    void read()
    const timer = loading ? setInterval(read, 2000) : undefined
    return () => { open.current = false; clearInterval(timer) }
  }, [loading])
  if (!now) return null
  const choose = async (to: Choice) => {
    setAsked(null)
    setSaving(true)
    await feedback.run(async () => {
      const said = await api.talkSetup(to)
      if (open.current) setNow(said)
    })
    if (open.current) setSaving(false)
  }
  const on = now.strength
  const of = (id: TalkStrength) => now.options.find((o) => o.id === id)!
  const gb = (n: number) => `${n.toFixed(1)} GB`
  const state = lost ? "The hub doesn't answer." : loading ? `Getting ${on ? NAME[on] : 'it'} ready, ${now.percent ?? 0}%. You can go on meanwhile.` : now.state === 'failed' ? `Not working: ${now.why}` : now.state === 'on' ? now.why ?? 'On. Press the headphones in a thread.' : 'Off. Speak to a thread, and hear its answers.'
  return (
    <Group title="Talk" note={state}>
      <Radios<Choice>
        name="talk-setup"
        label="Talk"
        value={asked ?? on ?? 'none'}
        saving={saving}
        onChange={(to) => (to === 'none' || of(to).download_gb === 0 ? void choose(to) : setAsked(to))}
        options={[
          ...(['best', 'light'] as const).map((id) => {
            const { recommended, off, download_gb, memory_gb } = of(id)
            return { id, label: recommended ? `${NAME[id]} (recommended)` : NAME[id], off, note: `${GOOD[id]} ${download_gb ? `${gb(download_gb)} download, ` : ''}${gb(memory_gb)} of memory${id === 'best' ? ' on the graphics card' : ''}.` }
          }),
          { id: 'none' as const, label: 'Off' },
        ]}
      />
      {asked && <Confirm text={`${NAME[asked]} downloads ${gb(of(asked).download_gb)} to the hub's computer.`} action="Download" onConfirm={() => void choose(asked)} onCancel={() => setAsked(null)} />}
      <Feedback text={feedback.text} />
    </Group>
  )
}
