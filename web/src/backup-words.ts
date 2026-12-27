// What the hub's nightly backup goes by, on its page (SettingsBackup.tsx) and on Machines (Replicas.tsx).

import { useMachineName, useStore } from './store.ts'
import { backupTrouble, placeOf, type BackupView } from '../../src/night-copy-types.ts'

/** The place he chose, and what he must see to, said with its name. */
export function useBackupWords(now: BackupView | null) {
  const machines = useStore((d) => d.state?.machines), named = useMachineName()
  const { place, elsewhere } = placeOf(now ?? {}, machines ?? [], named)
  return {
    place, elsewhere,
    trouble: now ? backupTrouble(now).map(({ days, why }) => ({ why, said: days ? `${place} has had no backup for ${days} days.` : 'The last backup failed.' })) : [],
  }
}
