// The app's own lock (lock.rs, Lock.swift): after a time away it asks for Face ID, Touch ID or Windows
// Hello before it shows a chat again. The app draws the cover and asks; this row only chooses the time.
import { useEffect, useState } from 'react'
import { appCan, invoke } from './native.ts'
import { Feedback, Group, Item, useFeedback } from './SettingsKit.tsx'

/** `by`: what this device asks with, null where it has neither a passcode nor Hello. `minutes` null: off. */
type Lock = { minutes: number | null; by: string | null }
const TIMES: Array<[string, number | null]> = [['Off', null], ['When I leave', 0], ['After 5 minutes', 5], ['After 1 hour', 60]]

export const canLock = () => appCan('app-lock')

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
