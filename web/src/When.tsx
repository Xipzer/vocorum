// Picking a time that isn't on the menu: a date and a time in this device's time zone,
// and for a scheduled message how often it repeats. One host in the app shell.

import { useEffect, useRef, useState } from 'react'
import { Dialog } from './Dialog.tsx'
import { failureText } from './failure.ts'
import { cronFor, remindTime, whenPicker, type Repeat, type WhenSpec } from './remind.ts'
import { store } from './store.ts'
import { FormError } from './ErrorNote.tsx'

const pad = (n: number) => String(n).padStart(2, '0')
const dateValue = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const timeValue = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`

export function WhenHost() {
  const [spec, setSpec] = useState<WhenSpec | null>(null)
  useEffect(() => {
    whenPicker.open = setSpec
    return () => {
      whenPicker.open = undefined
    }
  }, [])
  return spec ? <WhenDialog key={spec.title + spec.action} spec={spec} onClose={() => setSpec((now) => (now === spec ? null : now))} /> : null
}

function WhenDialog({ spec, onClose }: { spec: WhenSpec; onClose: () => void }) {
  // An hour from now, on the next whole quarter hour.
  const start = new Date(Math.ceil((Date.now() + 3_600_000) / 900_000) * 900_000)
  const [date, setDate] = useState(dateValue(start))
  const [time, setTime] = useState(timeValue(start))
  const [repeat, setRepeat] = useState<Repeat>('once')
  const [queue, setQueue] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const at = new Date(`${date}T${time}`)
  const valid = !Number.isNaN(at.getTime()) && (repeat !== 'once' || at.getTime() > Date.now())
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const weekday = Number.isNaN(at.getTime()) ? '' : at.toLocaleDateString(undefined, { weekday: 'long' })
  // Closed while it was being saved: a refusal is said where he is.
  const open = useRef(true)
  useEffect(() => { open.current = true; return () => { open.current = false } }, [])
  const submit = async (close: () => void) => {
    if (!valid) return setError(repeat === 'once' ? 'Pick a time in the future.' : 'Pick a date and a time.')
    setBusy(true)
    setError(null)
    const viewer = store.viewerGuard()
    try {
      await spec.onPick({ ...(repeat === 'once' ? { at: at.getTime() } : { cron: cronFor(at, repeat), at: at.getTime() }), ...(spec.choice && queue && { delivery: 'queue' as const }) })
      close()
    } catch (e) {
      if (open.current) setError(failureText(e))
      else if (viewer()) store.fail(e)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      title={spec.title}
      className="when"
      onClose={onClose}
      onSubmit={(close) => void submit(close)}
      footer={(close) => (
        <>
          <button type="button" className="button medium" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="button medium success" disabled={busy}>
            {spec.action}
          </button>
        </>
      )}
    >
      <div className="when-row">
        <label className="field">
          <span className="field-label">Date</span>
          <input type="date" value={date} min={dateValue(new Date())} onChange={(e) => setDate(e.target.value)} required />
        </label>
        <label className="field">
          <span className="field-label">Time</span>
          <input type="time" value={time} onChange={(e) => setTime(e.target.value)} required />
        </label>
      </div>
      {spec.repeat && (
        <label className="field">
          <span className="field-label">Repeat</span>
          <select value={repeat} onChange={(e) => setRepeat(e.target.value as Repeat)}>
            <option value="once">Once</option>
            <option value="daily">Every day</option>
            <option value="weekdays">Weekdays</option>
            <option value="weekly">Every {weekday || 'week'}</option>
          </select>
        </label>
      )}
      {spec.choice && (
        <label className="field">
          <span className="field-label">Delivery</span>
          <select value={queue ? 'queue' : 'interrupt'} onChange={(e) => setQueue(e.target.value === 'queue')}>
            <option value="interrupt">Interrupt if the agent is working</option>
            <option value="queue">Queue if the agent is working</option>
          </select>
        </label>
      )}
      <span className="field-description">
        {valid ? (repeat === 'once' ? `${remindTime(at.getTime())}, ` : '') : ''}
        {zone.replace(/_/g, ' ')} time.{repeat !== 'once' ? ' Repeats keep to UTC, so the hour can move when the clocks change.' : ''}
      </span>
      <FormError>{error}</FormError>
    </Dialog>
  )
}
