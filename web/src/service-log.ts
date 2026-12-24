import { useEffect, useState } from 'react'
import { ApiError, api } from './api.ts'
import { joinLines } from './log-lines.ts'
import { NO_ANSWER, type MachineLog } from './machine-log.ts'
import { store } from './store.ts'
import { whileSeen } from './while-seen.ts'

export const SERVICE_LOG_FEATURE = 'service-log'
const EVERY = 10_000

/** One service's own log, read again while it is looked at. */
export function useServiceLog(unit: string): MachineLog {
  const [log, setLog] = useState<MachineLog>({ machine: unit, lines: null, quiet: null })
  useEffect(() => {
    const viewer = store.viewerGuard()
    let live = true
    setLog({ machine: unit, lines: null, quiet: null })
    const read = () => void api.serviceLog(unit).then(
      ({ lines }) => { if (live && viewer()) setLog((was) => ({ machine: unit, lines: joinLines(was.lines ?? [], lines), quiet: null })) },
      (e: unknown) => {
        if (!live || !viewer()) return
        const gone = e instanceof ApiError && (e.status === 403 || e.status === 404)
        if (gone) off()
        setLog((was) => ({ ...was, quiet: gone ? 'Log unavailable.' : NO_ANSWER, retry: gone ? undefined : read }))
      },
    )
    const off = whileSeen(read, EVERY)
    return () => { live = false; off() }
  }, [unit])
  return log
}
