// What Settings, Backup shows (night-copy.ts, web/src/SettingsBackup.tsx), and what a place is called.

export type BackupView = {
  choice: 'here' | 'folder' | 'off'
  folder?: string
  /** Whether he has its key somewhere else than on the hub, as he said. */
  key_kept?: boolean
  /** What the folder goes by, where it is in one of the places found. */
  name?: string
  running: boolean
  /** He sits at the hub's own computer, and no device of his could confirm: it asks for none. */
  sits_there?: true
  /** The last that worked, in each place; why: what kept the newest from it. */
  here?: { at?: number; bytes?: number; why?: string }
  /** away: it was not there, which is no fault. days: so long has it had none, once that is two weeks. */
  there?: { at?: number; bytes?: number; why?: string; away?: true; days?: number }
  /** Where a folder can be, as far as was looked. First the other computer an agent made ready, where one was offered. */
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

/** The computer a store is on, as SSH calls it: sftp:sam@attic:/folder, sftp://sam@attic:22/folder. */
const computerOf = (folder: string) => /^sftp:(?:\/\/)?(?:[^@/]*@)?(\[[^\]]+\]|[^:/]+)/.exec(folder)?.[1]

/** What an offered one goes by: a name the hub has for exactly that computer, else its own, which nobody can dress up as
 *  one of his (attic.example.com is no Attic). address: all of it, for who offers a place decides where the files go. */
export function offerOf(folder: string, named: (machine: string) => string): { place: string; address: string } | null {
  const computer = computerOf(folder)
  return computer ? { place: computer.includes('.') ? computer : named(computer), address: folder.slice('sftp:'.length) } : null
}

/** What the chosen place goes by: another computer by the name the hub has for it, where it is one of its machines. */
export function placeOf({ folder = '', name }: { folder?: string; name?: string }, machines: readonly string[], named: (machine: string) => string): { place: string; elsewhere: boolean } {
  const computer = computerOf(folder), short = computer?.split('.')[0]
  if (!computer || !short) return { place: name ?? folder, elsewhere: Boolean(computer) }
  return { place: short === computer || machines.some((m) => m.toLowerCase() === short.toLowerCase()) ? named(short) : computer, elsewhere: true }
}
