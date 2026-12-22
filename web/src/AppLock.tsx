// The app's own lock (lock.rs, Lock.swift): after a time away it asks for Face ID, Touch ID or Windows
// Hello before it shows a chat again. The app draws the cover and asks; this row only chooses the time.
import { useEffect, useState } from 'react'
import { appCan, appReady, invoke } from './native.ts'
import { Feedback, Group, Item, useFeedback } from './SettingsKit.tsx'

/** `by`: what this device asks with, null where it has neither a passcode nor Hello. `minutes` null: off. */
type Lock = { minutes: number | null; by: string | null }
const TIMES: Array<[string, number | null]> = [['Off', null], ['When I leave', 0], ['After 5 minutes', 5], ['After 1 hour', 60]]

export const canLock = () => appCan('app-lock')

const hexOf = (rgb: string) => '#' + (/^rgb\((\d+), (\d+), (\d+)\)$/.exec(rgb)?.slice(1).map((n) => Number(n).toString(16).padStart(2, '0')).join('') ?? '')

/** The app draws its cover in this page's look, and while it is up nothing here plays on. A call does. */
export function installAppLock() {
  void appReady.then(() => {
    if (!canLock()) return
    let told = ''
    const look = () => {
      const { backgroundColor, color } = getComputedStyle(document.body)
      const args = { ground: hexOf(backgroundColor), ink: hexOf(color) }
      if (args.ground + args.ink === told) return
      told = args.ground + args.ink
      void invoke('lock_look', args).catch(() => {})
    }
    look()
    new MutationObserver(look).observe(document.documentElement, { attributeFilter: ['data-theme', 'data-theme-gradient'] })
    window.addEventListener('vocorum:locked', () => {
      for (const media of document.querySelectorAll<HTMLMediaElement>('video, audio')) if (!media.srcObject) media.pause()
    })
  })
}

export function AppLock() {
  const [lock, setLock] = useState<Lock | null>(null)
  const feedback = useFeedback({ latestOnly: true, target: 'app-lock' })
  useEffect(() => { void invoke<Lock>('lock_state').then(setLock, () => {}) }, [])
  const choose = (value: string) => void feedback.run(async () => {
    setLock(await invoke<Lock>('lock_set', { minutes: value === '' ? null : Number(value) }))
  })
  if (!lock) return null
  return (
    <Group title="App lock">
      <Item label="Lock Vocorum" note={lock.by
        ? `Asks for ${lock.by} when you come back. Only on this device.`
        : 'This device has no passcode or Windows Hello to ask for. Set one up first.'}>
        <select className="settings-input settings-select" aria-label="Lock Vocorum" disabled={!lock.by} value={lock.minutes ?? ''} onChange={(e) => choose(e.target.value)}>
          {TIMES.map(([words, minutes]) => <option key={words} value={minutes ?? ''}>{words}</option>)}
        </select>
      </Item>
      <Feedback text={feedback.text} />
    </Group>
  )
}
