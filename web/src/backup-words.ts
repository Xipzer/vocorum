// What the hub's nightly backup goes by, on its page (SettingsBackup.tsx) and on Machines (Replicas.tsx).

import { useMachineName, useStore } from './store.ts'
import { backupTrouble, offerOf, placeOf, type BackupView } from '../../src/night-copy-types.ts'

/** The place he chose, and what he must see to, said with its name. */
export function useBackupWords(now: BackupView | null) {
  const machines = useStore((d) => d.state?.machines), named = useMachineName()
  const { place, elsewhere } = placeOf(now ?? {}, machines ?? [], named)
  return {
    place, elsewhere,
    /** Where a folder can be. `offered`: another computer, made ready by an agent and his to choose. */
    found: (now?.found ?? []).map((f) => { const offer = offerOf(f.path, named); return { label: offer?.place ?? f.name, note: offer ? `Suggested by an agent: ${offer.address}` : f.path, path: f.path, offered: offer !== null } }),
    trouble: now ? backupTrouble(now).map(({ days, why }) => ({ why, said: days ? `${place} has had no backup for ${days} days.` : 'The last backup failed.' })) : [],
  }
}
