// Settings, Backup: how the last night's copy of the hub went, and where it goes (src/night-copy.ts). A folder is chosen,
// and the key of the copy in it shown, only after a fresh confirm, as with a secret.

import { useEffect, useState } from 'react'
import { api, type BackupView } from './api.ts'
import { ConfirmElsewhere, useConfirmers } from './elsewhere.tsx'
import { FormError } from './ErrorNote.tsx'
import { couldNotRead } from './failure.ts'
import { knownBackup, useKnown } from './known.ts'
import { Outlines } from './Outlines.tsx'
import { NotLoaded } from './NotLoaded.tsx'
import { PasteField } from './PasteField.tsx'
import { PressButton } from './PressButton.tsx'
import { confirmSecret } from './secret-confirm.ts'
import { room } from './service-words.ts'
import { Feedback, Group, Item, Page, Radios, useFeedback } from './SettingsKit.tsx'
import { store, useMachineName, useStore } from './store.ts'
import { dateTime } from './text.ts'
import { WaitLine } from './WaitRing.tsx'
import { failedBackup } from '../../src/night-copy-types.ts'

const KEY = 'backup-key'
const folderName = (path: string, found: BackupView['found']) => found.find((f) => path === f.path || path.startsWith(`${f.path}/`))?.name ?? path

/** The computer a store is on, as SSH calls it: sftp:sam@attic:/folder, sftp://sam@attic:22/folder. */
const computerOf = (folder: string) => /^sftp:(?:\/\/)?(?:[^@/]*@)?(\[[^\]]+\]|[^:/]+)/.exec(folder)?.[1]
/** By the name the hub has for it, where it is one of its machines. */
function useComputerName() {
  const machines = useStore((d) => d.state?.machines), named = useMachineName()
  return (host: string) => {
    const short = host.split('.')[0]!
    return short === host || machines?.some((m) => m.toLowerCase() === short.toLowerCase()) ? named(short) : host
  }
}

export function BackupPage() {
  const computerName = useComputerName()
  const [now, setNow] = useState<BackupView | null>(() => knownBackup.get('') ?? null)
  useKnown(knownBackup, '', now)
  const [unread, setUnread] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const [typed, setTyped] = useState('')
  const [key, setKey] = useState<string | null>(null)
  const { here: confirms } = useConfirmers()
  const choice = useFeedback({ latestOnly: true, target: 'backup' })
  const folder = useFeedback()
  const load = () => {
    const viewer = store.viewerGuard()
    setUnread(null)
    void api.backup().then((said) => { if (viewer()) setNow(said) }, (e) => { if (viewer()) setUnread(couldNotRead("Couldn't load your backup.", e)) })
  }
  const running = now?.running
  useEffect(() => {
    load()
    const timer = running ? setInterval(load, 2000) : undefined
    return () => clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running])
  // As a secret's value: the app put away takes it off the screen, and off the system's picture of it.
  useEffect(() => {
    if (key === null) return
    const cover = () => { if (document.hidden) setKey(null) }
    document.addEventListener('visibilitychange', cover)
    return () => document.removeEventListener('visibilitychange', cover)
  }, [key])
  if (!now) return <Page title="Backup" stacked><Group title="Last backup">{unread ? <NotLoaded line reads={load}>{unread}</NotLoaded> : <Outlines of="setting" label="Loading your backup" />}</Group></Page>

  const use = (path: string) => folder.run(async () => {
    const { value, ...said } = await confirmSecret<BackupView & { value: string }>(KEY, 'change', { folder: path })
    setNow(said)
    setKey(value)
    setPicking(false)
    setTyped('')
  })
  const computer = computerOf(now.folder ?? '')
  const last = (went: BackupView['there']) => running ? <WaitLine>Making one now</WaitLine> : went?.at ? `${dateTime(went.at)} · ${room(went.bytes ?? 0)}` : went?.why ? 'None yet' : 'None yet. The first comes by itself soon.'
  const place = (label: string, went: BackupView['there'], control?: React.ReactNode) => (
    <Item label={label} note={<>{last(went)}{!running && went?.why && <><br />{went.why}</>}</>}>{control}</Item>
  )
  return (
    <Page title="Backup" stacked>
      {unread && <NotLoaded line reads={load}>{unread}</NotLoaded>}
      <Group title="Last backup">
        {now.choice === 'off' ? <Item label="Off" note={now.here?.at ? `The last one is from ${dateTime(now.here.at)}.` : 'There is none.'} /> : place('On the hub’s computer', now.here)}
        {now.folder && place(computer ? computerName(computer) : folderName(now.folder, now.found), now.there, confirms && !picking && <button className="button" onClick={() => setPicking(true)}>Change</button>)}
        {now.folder && (
          <Item label="Its key" note={key === null ? `Opens the backup ${computer ? 'there' : 'in your folder'}. Keep it somewhere else.` : <span className="settings-secret-value"><code>{key}</code></span>}>
            {confirms ? <PressButton className="button" onPress={() => (key !== null ? setKey(null) : folder.run(async () => setKey((await confirmSecret<{ value: string }>(KEY, 'reveal')).value)))}>{key !== null ? 'Hide' : 'Show'}</PressButton>
              : <ConfirmElsewhere url="#/settings/backup" verb="Show or change" className="button" />}
          </Item>
        )}
        {!picking && <Feedback text={folder.text} />}
        {failedBackup(now) && <FormError busy={running} retry={() => void choice.run(async () => setNow(await api.backUpNow()))}>The last backup failed.</FormError>}
      </Group>
      <Group title="Every night">
        <Radios name="backup" label="Every night" value={picking ? 'folder' : now.choice} onChange={(to) => {
          setPicking(to === 'folder')
          if (to === 'folder') return
          setKey(null)
          return choice.run(async () => setNow(await api.chooseBackup(to)))
        }} options={[
          { id: 'here', label: 'On the hub’s computer', note: 'Everything but the files people sent.' },
          { id: 'folder', label: 'Also in a folder I choose', note: 'With the files. A drive, a cloud folder or another computer.' },
          { id: 'off', label: 'Off' },
        ]} />
        <Feedback text={choice.text} />
      </Group>
      {picking && (
        <Group title="Folder">
          {confirms ? <>
            {now.found.map((f) => <Item key={f.path} label={f.name} note={f.path}><PressButton className="button" aria-label={`Use ${f.name}`} onPress={() => use(f.path)}>Use</PressButton></Item>)}
            <form className="settings-field" onSubmit={(e) => { e.preventDefault(); if (typed.trim()) void use(typed) }}>
              <div className="settings-field-row"><PasteField className="settings-input" autoComplete="off" placeholder={now.found.length ? 'Another folder on the hub’s computer' : 'Full path on the hub’s computer'} aria-label="Full path of a folder" value={typed} onChange={(e) => setTyped(e.target.value)} />
              <PressButton className="button success" disabled={!typed.trim()} onPress={() => use(typed)}>Use</PressButton></div>
            </form>
          </> : <div className="settings-actions confirm-elsewhere"><ConfirmElsewhere url="#/settings/backup" verb="Choose" className="button" /></div>}
          <p className="settings-note backup-command">For another computer, run on the hub’s computer: <code>vocorum backup --nightly sftp:attic:/folder</code></p>
          <Feedback text={folder.text} />
        </Group>
      )}
    </Page>
  )
}
