// What Settings, Backup shows (night-copy.ts, web/src/SettingsBackup.tsx).

export type BackupView = {
  choice: 'here' | 'folder' | 'off'
  folder?: string
  running: boolean
  /** The last that worked, in each place; why: what kept the newest from it. */
  here?: { at?: number; bytes?: number; why?: string }
  /** away: it was not there, which is no fault. */
  there?: { at?: number; bytes?: number; why?: string; away?: true }
  found: Array<{ name: string; path: string }>
}

/** Why the last one failed, or undefined. A place that was away is no failure. */
export const failedBackup = ({ choice, here, there }: BackupView): string | undefined =>
  choice === 'off' ? undefined : (here?.why ?? (there?.away ? undefined : there?.why))
