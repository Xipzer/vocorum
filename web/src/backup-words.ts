// What the hub's nightly backup goes by, on its page (SettingsBackup.tsx) and on Machines (Replicas.tsx).

import { useMachineName, useStore } from './store.ts'
import { backupTrouble, type BackupView } from '../../src/night-copy-types.ts'

/** The computer a store is on, as SSH calls it: sftp:sam@attic:/folder, sftp://sam@attic:22/folder. */
const computerOf = (folder: string) => /^sftp:(?:\/\/)?(?:[^@/]*@)?(\[[^\]]+\]|[^:/]+)/.exec(folder)?.[1]

/** The place he chose: another computer by the name the hub has for it, where it is one of its machines. And what he must
 *  see to, said with that name. */
export function useBackupWords(now: BackupView | null) {
  const machines = useStore((d) => d.state?.machines), named = useMachineName()
  const folder = now?.folder ?? '', computer = computerOf(folder), short = computer?.split('.')[0]
  const place = !computer || !short ? now?.name ?? folder : short === computer || machines?.some((m) => m.toLowerCase() === short.toLowerCase()) ? named(short) : computer
  return {
    place, elsewhere: Boolean(computer),
    trouble: now ? backupTrouble(now).map(({ days, why }) => ({ why, said: days ? `${place} has had no backup for ${days} days.` : 'The last backup failed.' })) : [],
  }
}
