// What Settings, Backup shows (night-copy.ts, web/src/SettingsBackup.tsx).

export type BackupView = {
  choice: 'here' | 'folder' | 'off'
  folder?: string
  /** What the folder goes by, where it is in one of the places found. */
  name?: string
  running: boolean
  /** The last that worked, in each place; why: what kept the newest from it. */
  here?: { at?: number; bytes?: number; why?: string }
  /** away: it was not there, which is no fault. days: so long has it had none, once that is two weeks. */
  there?: { at?: number; bytes?: number; why?: string; away?: true; days?: number }
  /** Where a folder can be, as far as was looked. */
  found: Array<{ name: string; path: string }>
  looking: boolean
}

/** What he must see to, each place for itself. A chosen one that was away is no failure, until it has had none for `days`. */
export function backupTrouble({ choice, here, there }: BackupView): Array<{ days?: number; why: string }> {
  if (choice === 'off') return []
  return [
    ...(here?.why ? [{ why: here.why }] : []),
    ...(there?.days ? [{ days: there.days, why: there.why ?? '' }] : there?.why && !there.away ? [{ why: there.why }] : []),
  ]
}
