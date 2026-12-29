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
import { hubNow } from './hub-clock.ts'
import { motion } from './text.ts'
import { MoveHub } from './MoveHub.tsx'
import { NotLoaded } from './NotLoaded.tsx'
import { PasteField } from './PasteField.tsx'
import { PressButton } from './PressButton.tsx'
import { confirmSecret } from './secret-confirm.ts'
import { keySaver } from './save-key.ts'
import { room } from './service-words.ts'
import { Act, Behind, Feedback, Group, Item, Page, Radios, Thing, useFeedback, useRoomy } from './SettingsKit.tsx'
import { StateSign, type Standing } from './state-sign.tsx'
import { store } from './store.ts'
import { dateTime } from './text.ts'
import { WaitLine } from './WaitRing.tsx'

const KEY = 'backup-key'
const HERE = 'On the hub’s computer'
const WAYS = [
  { id: 'here', label: HERE, note: 'Without the files. Lost with that computer.' },
  { id: 'folder', label: 'Also in a folder I choose', note: 'With the files. A drive, cloud or computer.' },
  { id: 'off', label: 'Off' },
] satisfies Array<{ id: BackupView['choice']; label: string; note?: string }>
// A nightly copy that is older has missed a night at least.
const FRESH_MS = 2 * 86_400_000
/** How the last one in a place stands: nothing to say of it while there is none. One that failed since is there to be looked at,
 *  one whose place was only away is not. */
const stands = (went: BackupView['there']): Standing | undefined =>
  went?.at ? (went.why && !went.away) || hubNow() - went.at > FRESH_MS ? 'todo' : 'done' : undefined

export function BackupPage() {
  const [now, setNow] = useState<BackupView | null>(() => knownBackup.get('') ?? null)
  useKnown(knownBackup, '', now)
  const [unread, setUnread] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const [typed, setTyped] = useState('')
  const [key, setKey] = useState<string | null>(null)
  // He was asked to save it: what came of that he alone knows. Its sheet may have put the app away, and the key with it.
  const [saved, setSaved] = useState(false)
  const { place, elsewhere, trouble, found } = useBackupWords(now)
  const confirmers = useConfirmers(), there = now?.sits_there === true && !confirmers.here && !confirmers.others.length, confirms = confirmers.here || there
  // Where a row has no room for more, what went wrong in a place and another folder stand on pages of their own.
  const roomy = useRoomy(), [open, setOpen] = useState<'here' | 'there' | 'folder' | 'key' | null>(null)
  const choice = useFeedback({ latestOnly: true, target: 'backup' })
  const folder = useFeedback()
  // To move, it is saved once more first. `folder`: he has none yet, and chooses one. Else when the last one was made before this,
  // and whether the hub was asked by now.
  const [moving, setMoving] = useState<'folder' | { before: number; asked: boolean } | null>(null)
  const load = (places?: boolean) => {
    const viewer = store.viewerGuard()
    // Above what is known it stands until there is an answer: it is asked every two seconds, and came and went with each.
    if (!now) setUnread(null)
    return api.backup(places).then((said) => { if (viewer()) (setNow(said), setUnread(null)) }, (e) => { if (viewer()) setUnread(couldNotRead("Couldn't load your backup.", e)) })
  }
  const running = now?.running, looking = now?.looking
  useEffect(() => {
    const timer = running || looking || (moving === 'folder' && !confirms) ? setInterval(() => void load(), 2000) : undefined
    return () => clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, looking, moving, confirms])
  // Chosen here or, where only another device can confirm it, there: the first one is on its way.
  const chosen = now?.folder !== undefined
  useEffect(() => { if (chosen) setMoving((was) => (was === 'folder' ? { before: 0, asked: true } : was)) }, [chosen])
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
  // What he chooses stands first. The places it goes to come and go with that, once the hub has answered: over the choices they
  // took what he had pressed from under his finger, and the next tap was on "Off", which asks nothing.
  if (!now) return (
    <Page title="Backup" stacked>
      <Group title="Every night">{unread ? <Radios name="backup" label="Every night" value={null} disabled options={WAYS} /> : <Outlines of="night" />}</Group>
      <Group title="Last backup">{unread ? <NotLoaded line reads={load}>{unread}</NotLoaded> : <Outlines of="setting" label="Loading your backup" />}</Group>
    </Page>
  )

  // One made ready for him stands there without being looked for; the rest once he wants a folder.
  const places = picking ? found : found.filter((f) => f.offered)
  // A device that can confirm has come since: from now on the page asks.
  const refused = (why: unknown) => { void load(); throw why }
  const use = (path: string) => folder.run(async () => {
    const { value, ...said } = await (there ? api.chooseFolderThere(path).catch(refused) : confirmSecret<BackupView & { value: string }>(KEY, 'change', { folder: path }))
    setNow(said)
    setKey(value)
    if (!roomy && !moving && said.key_kept === false) setOpen('key')
    setPicking(false)
    setTyped('')
  })
  const last = (went: BackupView['there']) => running ? <WaitLine>Making one now</WaitLine> : went?.at ? `${dateTime(went.at)} · ${room(went.bytes ?? 0)}` : went?.why ? 'None yet' : 'None yet. The first comes by itself soon.'
  const again = () => choice.run(async () => setNow(await api.backUpNow()))
  const move = async () => {
    if (now.folder) {
      const before = now.there?.at ?? 0
      setMoving({ before, asked: false })
      await again()
      // Closed meanwhile, it stays closed.
      return setMoving((was) => was && { before, asked: true })
    }
    setMoving('folder')
    setPicking(true)
    void load(true)
    document.querySelector('[role=radiogroup][aria-label="Every night"]')?.scrollIntoView({ behavior: motion(), block: 'center' })
  }
  const change = now.folder && confirms && !picking ? () => { setPicking(true); void load(true) } : undefined
  const row = (label: string, went: BackupView['there'], of: 'here' | 'there', control?: React.ReactNode) => !roomy && !running && went?.why
    ? <Item label={label} state={stands(went)} note={went.why.replace(/(?<=\.) .*/, '')} opens={() => setOpen(of)} />
    : <Item label={label} state={stands(went)} note={<>{last(went)}{!running && went?.why && <><br />{went.why}</>}</>}>{control}</Item>
  // Its key: shown, it can be saved by what this device has for that; whether it was, he says himself.
  const unkept = now.key_kept === false
  const show = () => folder.run(async () => setKey((await (there ? api.keyThere().catch(refused) : confirmSecret<{ value: string }>(KEY, 'reveal'))).value))
  const kept = () => folder.run(async () => { setNow(await api.keyKept()); setKey(null); setOpen(null) })
  const save = keySaver(), saves = save && !saved && key !== null ? () => folder.run(async () => { if (await save(key)) setSaved(true) }) : null
  const keeps = saved || key !== null ? saved ? 'It is saved' : 'I wrote it down' : null
  const wrong = open === 'here' ? now.here : open === 'there' ? now.there : undefined
  const take = <PressButton className="button success" disabled={!typed.trim()} onPress={() => use(typed)}>Use</PressButton>
  const other = (
    <form className="settings-field" onSubmit={(e) => { e.preventDefault(); if (typed.trim()) void use(typed) }}>
      <div className="settings-field-row"><PasteField className="settings-input" autoComplete="off" placeholder={now.found.length ? 'Another folder on the hub’s computer' : 'Full path on the hub’s computer'} aria-label="Full path of a folder" value={typed} onChange={(e) => setTyped(e.target.value)} />
      {roomy && take}</div>
    </form>
  )
  const command = <p className="settings-note backup-command">For another computer, ask your agent, or run on the hub’s computer: <code>vocorum backup --nightly sftp:attic:/folder</code></p>
  return (
    <Page title="Backup" stacked>
      <Group title="Every night">
        <Radios name="backup" label="Every night" value={picking ? 'folder' : now.choice} onChange={(to) => {
          setPicking(to === 'folder')
          setMoving(null)
          // A drive may have been put in since.
          if (to === 'folder') return void load(true)
          setKey(null)
          return choice.run(async () => setNow(await api.chooseBackup(to)))
        }} options={WAYS} />
        <Feedback text={choice.text} />
      </Group>
      <Group title="Last backup">
        {unread && <NotLoaded line reads={load}>{unread}</NotLoaded>}
        {now.choice === 'off' ? <Item label="Off" note={now.here?.at ? `The last one is from ${dateTime(now.here.at)}.` : 'There is none.'} /> : row(HERE, now.here, 'here')}
        {now.folder && row(place, now.there, 'there', change && <button className="button" onClick={change}>Change</button>)}
        {now.folder && (
          unkept && confirms && !roomy ? <Item label="Its key" state="todo" note="Without it nobody can open the backup." opens={() => setOpen('key')} /> : (
            <Item label="Its key" state={now.key_kept === undefined ? undefined : unkept ? 'todo' : 'done'} note={key !== null ? <span className="settings-secret-value"><code>{key}</code></span>
              : unkept ? 'Without it nobody can open the backup. Keep it somewhere else.'
              : roomy ? `Opens the backup ${elsewhere ? 'there' : 'in your folder'}. Keep it somewhere else.` : 'Keep it somewhere else.'}>
              {!confirms ? <ConfirmElsewhere url="#/settings/backup" verb="Show or change" className="button" />
                : key !== null && !unkept ? <button type="button" className="button" onClick={() => setKey(null)}>Hide</button>
                : <div className="settings-actions">
                  {key === null && <PressButton className="button" onPress={show}>Show</PressButton>}
                  {unkept && saves && <PressButton className="button" onPress={saves}>Save it</PressButton>}
                  {unkept && keeps && <PressButton className="button" onPress={kept}>{keeps}</PressButton>}
                </div>}
            </Item>
          )
        )}
        {!picking && !places.length && <Feedback text={folder.text} />}
        {(moving === null || moving === 'folder') && trouble.map(({ said }) => <FormError key={said} busy={running} retry={() => void again()}>{said}</FormError>)}
      </Group>
      {(picking || places.length > 0) && (
        <Group title="Folder">
          {confirms ? <>
            {places.map((f) => <Item key={f.path} label={f.label} note={f.note}><PressButton className="button" aria-label={`Use ${f.label}`} onPress={() => use(f.path)}>Use</PressButton></Item>)}
            {picking && (roomy ? other : <Act icon="folder" opens onPress={() => setOpen('folder')}>Another folder</Act>)}
          </> : <div className="settings-actions confirm-elsewhere"><ConfirmElsewhere url="#/settings/backup" verb="Choose" className="button" /></div>}
          {picking && roomy && command}
          <Feedback text={folder.text} />
        </Group>
      )}
      <Group title="New computer">
        <Item label="Move Vocorum to another computer" note="Everything goes along. This one steps back."><PressButton className="button" onPress={move}>Move</PressButton></Item>
      </Group>
      {moving !== null && moving !== 'folder' && (
        <MoveHub place={place} code={key} saved={running || !moving.asked ? null : (now.there?.at ?? 0) > moving.before && !now.there?.why} wrong={now.there?.why ?? choice.text?.text} again={() => void move()} onClose={() => setMoving(null)} />
      )}
      {!roomy && wrong?.why && (
        <Behind title="Backup" onBack={() => setOpen(null)}>
          <Thing picture={<span className="settings-thing-sign"><StateSign state={stands(wrong) ?? 'todo'} size={34} /></span>} name={open === 'here' ? HERE : place}>{wrong.why}</Thing>
          {wrong.at && <Group><Item label="The last one" value={dateTime(wrong.at)} /></Group>}
          <Group>
            <Act icon="retry" onPress={async () => { await again(); setOpen(null) }}>Back up now</Act>
            {open === 'there' && change && <Act icon="folder" onPress={() => { setOpen(null); change() }}>Change folder</Act>}
          </Group>
        </Behind>
      )}
      {!roomy && open === 'key' && (
        <Behind title="Its key" onBack={() => { setOpen(null); setKey(null) }}>
          <Thing picture={<span className="settings-thing-sign"><StateSign state="todo" size={34} /></span>} name={key === null ? 'Not kept anywhere else' : <span className="settings-secret-value"><code>{key}</code></span>}>
            Without it nobody can open the backup.
          </Thing>
          <Group>
            {key === null && <Act icon="eye" onPress={show}>Show</Act>}
            {saves && <Act icon="share" onPress={saves}>Save it</Act>}
            {keeps && <Act icon="check" onPress={kept}>{keeps}</Act>}
          </Group>
          <Feedback text={folder.text} />
        </Behind>
      )}
      {!roomy && open === 'folder' && picking && (
        <Behind title="Another folder" onBack={() => setOpen(null)}>
          {other}
          <div className="settings-actions end">{take}</div>
          {command}
          <Feedback text={folder.text} />
        </Behind>
      )}
    </Page>
  )
}
