// Settings, Backup: how the last night's copy of the hub went, and where it goes (src/night-copy.ts). A folder is chosen,
// and the key of the copy in it shown, only after a fresh confirm, as with a secret.

import { useEffect, useState } from 'react'
import { api, type BackupView } from './api.ts'
import { useBackupWords } from './backup-words.ts'
import { ConfirmElsewhere, useConfirmers } from './elsewhere.tsx'
import { FormError } from './ErrorNote.tsx'
import { couldNotRead } from './failure.ts'
import { knownBackup, useKnown } from './known.ts'
import { Outlines } from './Outlines.tsx'
import { useWhenCut } from './hub-away.ts'
import { NotLoaded } from './NotLoaded.tsx'
import { PasteField } from './PasteField.tsx'
import { PressButton } from './PressButton.tsx'
import { confirmSecret } from './secret-confirm.ts'
import { room } from './service-words.ts'
import { Feedback, Group, Item, Page, Radios, useFeedback } from './SettingsKit.tsx'
import type { Standing } from './state-sign.tsx'
import { store } from './store.ts'
import { dateTime } from './text.ts'
import { WaitLine } from './WaitRing.tsx'

const KEY = 'backup-key'
// A nightly copy that is older has missed a night at least.
const FRESH_MS = 2 * 86_400_000
/** How the last one in a place stands: nothing to say of it while there is none. One that failed since is there to be looked at,
 *  one whose place was only away is not. */
const stands = (went: BackupView['there']): Standing | undefined =>
  went?.at ? (went.why && !went.away) || Date.now() - went.at > FRESH_MS ? 'todo' : 'done' : undefined

export function BackupPage() {
  const [now, setNow] = useState<BackupView | null>(() => knownBackup.get('') ?? null)
  useKnown(knownBackup, '', now)
  const [unread, setUnread] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const [typed, setTyped] = useState('')
  const [key, setKey] = useState<string | null>(null)
  const { place, elsewhere, trouble, found } = useBackupWords(now)
  const { here: confirms } = useConfirmers()
  const choice = useFeedback({ latestOnly: true, target: 'backup' })
  const folder = useFeedback()
  const load = (places?: boolean) => {
    const viewer = store.viewerGuard()
    // Above what is known it stands until there is an answer: it is asked every two seconds, and came and went with each.
    if (!now) setUnread(null)
    return api.backup(places).then((said) => { if (viewer()) (setNow(said), setUnread(null)) }, (e) => { if (viewer()) setUnread(couldNotRead("Couldn't load your backup.", e)) })
  }
  const running = now?.running, looking = now?.looking
  useEffect(() => {
    const timer = running || looking ? setInterval(() => void load(), 2000) : undefined
    return () => clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, looking])
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => void load(true), [])
  useWhenCut(load)
  // As a secret's value: the app put away takes it off the screen, and off the system's picture of it.
  useEffect(() => {
    if (key === null) return
    const cover = () => { if (document.hidden) setKey(null) }
    document.addEventListener('visibilitychange', cover)
    return () => document.removeEventListener('visibilitychange', cover)
  }, [key])
  if (!now) return <Page title="Backup" stacked><Group title="Last backup">{unread ? <NotLoaded line reads={load}>{unread}</NotLoaded> : <Outlines of="setting" label="Loading your backup" />}</Group></Page>

  // One made ready for him stands there without being looked for; the rest once he wants a folder.
  const places = picking ? found : found.filter((f) => f.offered)
  const use = (path: string) => folder.run(async () => {
    const { value, ...said } = await confirmSecret<BackupView & { value: string }>(KEY, 'change', { folder: path })
    setNow(said)
    setKey(value)
    setPicking(false)
    setTyped('')
  })
  const last = (went: BackupView['there']) => running ? <WaitLine>Making one now</WaitLine> : went?.at ? `${dateTime(went.at)} · ${room(went.bytes ?? 0)}` : went?.why ? 'None yet' : 'None yet. The first comes by itself soon.'
  const row = (label: string, went: BackupView['there'], control?: React.ReactNode) => (
    <Item label={label} state={stands(went)} note={<>{last(went)}{!running && went?.why && <><br />{went.why}</>}</>}>{control}</Item>
  )
  return (
    <Page title="Backup" stacked>
      <Group title="Last backup">
        {unread && <NotLoaded line reads={load}>{unread}</NotLoaded>}
        {now.choice === 'off' ? <Item label="Off" note={now.here?.at ? `The last one is from ${dateTime(now.here.at)}.` : 'There is none.'} /> : row('On the hub’s computer', now.here)}
        {now.folder && row(place, now.there, confirms && !picking && <button className="button" onClick={() => { setPicking(true); load(true) }}>Change</button>)}
        {now.folder && (
          <Item label="Its key" note={key === null ? `Opens the backup ${elsewhere ? 'there' : 'in your folder'}. Keep it somewhere else.` : <span className="settings-secret-value"><code>{key}</code></span>}>
            {confirms ? <PressButton className="button" onPress={() => (key !== null ? setKey(null) : folder.run(async () => setKey((await confirmSecret<{ value: string }>(KEY, 'reveal')).value)))}>{key !== null ? 'Hide' : 'Show'}</PressButton>
              : <ConfirmElsewhere url="#/settings/backup" verb="Show or change" className="button" />}
          </Item>
        )}
        {!picking && !places.length && <Feedback text={folder.text} />}
        {trouble.map(({ said }) => <FormError key={said} busy={running} retry={() => void choice.run(async () => setNow(await api.backUpNow()))}>{said}</FormError>)}
      </Group>
      <Group title="Every night">
        <Radios name="backup" label="Every night" value={picking ? 'folder' : now.choice} onChange={(to) => {
          setPicking(to === 'folder')
          // A drive may have been put in since.
          if (to === 'folder') return void load(true)
          setKey(null)
          return choice.run(async () => setNow(await api.chooseBackup(to)))
        }} options={[
          { id: 'here', label: 'On the hub’s computer', note: 'Everything but the files people sent.' },
          { id: 'folder', label: 'Also in a folder I choose', note: 'With the files. A drive, a cloud folder or another computer.' },
          { id: 'off', label: 'Off' },
        ]} />
        <Feedback text={choice.text} />
      </Group>
      {(picking || places.length > 0) && (
        <Group title="Folder">
          {confirms ? <>
            {places.map((f) => <Item key={f.path} label={f.label} note={f.note}><PressButton className="button" aria-label={`Use ${f.label}`} onPress={() => use(f.path)}>Use</PressButton></Item>)}
            {picking && <form className="settings-field" onSubmit={(e) => { e.preventDefault(); if (typed.trim()) void use(typed) }}>
              <div className="settings-field-row"><PasteField className="settings-input" autoComplete="off" placeholder={now.found.length ? 'Another folder on the hub’s computer' : 'Full path on the hub’s computer'} aria-label="Full path of a folder" value={typed} onChange={(e) => setTyped(e.target.value)} />
              <PressButton className="button success" disabled={!typed.trim()} onPress={() => use(typed)}>Use</PressButton></div>
            </form>}
          </> : <div className="settings-actions confirm-elsewhere"><ConfirmElsewhere url="#/settings/backup" verb="Choose" className="button" /></div>}
          {picking && <p className="settings-note backup-command">For another computer, run on the hub’s computer: <code>vocorum backup --nightly sftp:attic:/folder</code></p>}
          <Feedback text={folder.text} />
        </Group>
      )}
    </Page>
  )
}
