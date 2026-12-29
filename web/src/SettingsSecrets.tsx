// Settings, Secrets: passwords and keys stored once on the hub, which agents use by name and never
// see. Names and uses are listed freely; a value is shown or changed only after a fresh passkey
// (in the app, Face ID, Touch ID or Windows Hello). See docs/secrets-vault.md.

import { useEffect, useRef, useState } from 'react'
import { LIES, useTyped } from './kept.ts'
import { api, type SecretInfo } from './api.ts'
import { ConfirmElsewhere, useConfirmers } from './elsewhere.tsx'
import { confirmSecret } from './secret-confirm.ts'
import { Act, Behind, Feedback, Group, Item, Page, Thing, ThingSign, useFeedback, useKept, useRoomy } from './SettingsKit.tsx'
import { Confirm } from './Confirm.tsx'
import { useWhenCut } from './hub-away.ts'
import { MachineFace, MachineFaces } from './MachineFace.tsx'
import { NotLoaded } from './NotLoaded.tsx'
import { couldNotRead } from './failure.ts'
import { hubNow } from './hub-clock.ts'
import { knownSecrets, useKnown } from './known.ts'
import { Outlines } from './Outlines.tsx'
import { PasteField } from './PasteField.tsx'
import { NO_FILL } from './save-key.ts'
import { PressButton } from './PressButton.tsx'
import { useSeenWhole } from './scroll-anchor.ts'
import { Switch } from './Switch.tsx'
import { machineName, store, useStore } from './store.ts'
import { ageIn, dayMonth } from './time-format.ts'
import { dateTime } from './text.ts'
import { AS_TYPED } from './keyboard-asks.ts'

const NAME = /^[A-Z][A-Z0-9_]{0,63}$/
const ago = (ms: number) => dateTime(ms)

// `had`: what the secret allows already, so that one that is gone can be taken off.
function Machines({ all, had = [], picked, onChange }: { all: string[]; had?: string[]; picked: string[]; onChange: (machines: string[]) => void }) {
  const roomy = useRoomy()
  const gone = had.filter((m) => !all.some((a) => a.toLowerCase() === m))
  if (all.length + gone.length === 0) return <div className="settings-item-note">No machines yet: add one, then allow it here.</div>
  return (
    <>
      {[...all, ...gone].map((m) => {
        const label = `Agents on ${machineName(m)} may use it`
        return <Item key={m} label={roomy ? label : machineName(m)} lead={!roomy && <MachineFace machine={m} named />} note={gone.includes(m) ? 'No longer connected to this hub' : undefined}>
          <Switch label={label} checked={picked.includes(m.toLowerCase())} onChange={(on) => onChange(on ? [...picked, m.toLowerCase()] : picked.filter((p) => p !== m.toLowerCase()))} />
        </Item>
      })}
    </>
  )
}

type SecretProps = { secret: SecretInfo; machines: string[]; onChanged: (list?: SecretInfo) => void }
/** What can be done with one, wherever it is drawn. */
function useSecret({ secret, onChanged }: Pick<SecretProps, 'secret' | 'onChanged'>) {
  const [shown, setShown] = useState<string | null>(null)
  // One deleted and made anew under its name is another secret.
  const [value, setValue, doneValue] = useTyped(`secret-value:${secret.name}:${secret.created_at}`, '', LIES)
  const [allowed, setAllowed, doneAllowed] = useTyped(`secret-on:${secret.name}:${secret.created_at}`, secret.machines, LIES)
  const feedback = useFeedback()
  const { here } = useConfirmers()
  // As in the card that asks for one (SecretAsk.tsx): the app put away takes it off the screen, and off the system's picture of it.
  useEffect(() => {
    if (shown === null) return
    const cover = () => { if (document.hidden) setShown(null) }
    document.addEventListener('visibilitychange', cover)
    return () => document.removeEventListener('visibilitychange', cover)
  }, [shown])
  return {
    shown, value, setValue, allowed, setAllowed, feedback, here,
    drop: () => { doneValue(); doneAllowed() },
    show: () => (shown !== null ? setShown(null) : feedback.run(async () => setShown((await confirmSecret<{ value: string }>(secret.name, 'reveal')).value))),
    // `value`: only what stands on the page he presses Save on.
    save: (value: string, done?: () => void) => feedback.run(async () => {
      onChanged(await confirmSecret<SecretInfo>(secret.name, 'change', { ...(value && { value }), machines: allowed }))
      if (value) doneValue()
      doneAllowed()
      done?.()
    }, 'Saved.'),
    remove: () => feedback.run(() => api.removeSecret(secret.name).then(() => onChanged())),
  }
}
const Gone = ({ name, onClose, onConfirm }: { name: string; onClose: () => void; onConfirm: () => unknown }) => <Confirm title={`Remove ${name}?`} line="Agents can no longer use it." action="Remove" icon="trash" danger onClose={onClose} onConfirm={onConfirm} />

function SecretRow({ secret, machines, onChanged }: SecretProps) {
  const { shown, value, setValue, allowed, setAllowed, feedback, here, show, save, remove, drop } = useSecret({ secret, onChanged })
  const [editing, setEditing] = useKept(`secret ${secret.name}, changed`, false)
  const [removing, setRemoving] = useState(false)
  const row = useRef<HTMLDivElement>(null)
  useSeenWhole(row, editing || shown)
  const last = secret.last_used ? `Last used ${ago(secret.last_used.at)} on ${machineName(secret.last_used.machine)}` : 'Never used'
  const where = secret.machines.length ? `Agents on ${secret.machines.map(machineName).join(', ')}` : 'No agent may use it yet'
  return (
    <div ref={row} className="settings-list-row settings-secret">
      <div className="settings-item-text">
        <div className="settings-label">
          <code>{secret.name}</code>
        </div>
        <div className="settings-item-note">
          {where} · {last}
        </div>
        {shown !== null && (
          <div className="settings-secret-value">
            <code>{shown}</code>
          </div>
        )}
        {editing && (
          <div className="settings-secret-edit">
            <PasteField className="settings-input" type="password" autoComplete={NO_FILL} placeholder="New value (leave empty to keep it)" aria-label={`New value for ${secret.name}`} value={value} onChange={(e) => setValue(e.target.value)} />
            <Machines all={machines} had={secret.machines} picked={allowed} onChange={setAllowed} />
            <div className="settings-actions">
              <button className="button" onClick={() => (drop(), setEditing(false))}>
                Cancel
              </button>
              <PressButton className="button success" onPress={() => save(value, () => setEditing(false))}>
                Save
              </PressButton>
            </div>
          </div>
        )}
        <Feedback text={feedback.text} />
      </div>
      {!editing && (
        <div className="settings-actions">
          {here && <><PressButton className="button" onPress={show}>
            {shown !== null ? 'Hide' : 'Show'}
          </PressButton>
          <button className="button" onClick={() => setEditing(true)}>
            Change
          </button></>}
          <button className="button soft-danger" onClick={() => setRemoving(true)}>
            Remove
          </button>
        </div>
      )}
      {removing && <Gone name={secret.name} onClose={() => setRemoving(false)} onConfirm={remove} />}
    </div>
  )
}

/** The page behind its row. */
function SecretPage({ secret, machines, onChanged, onBack }: SecretProps & { onBack: () => void }) {
  const { shown, value, setValue, allowed, setAllowed, feedback, here, show, save, remove } = useSecret({ secret, onChanged })
  const [changing, setChanging] = useKept(`secret ${secret.name}, changed`, false)
  const [removing, setRemoving] = useState(false)
  const used = secret.last_used
  const picked = [...allowed].sort().join() !== [...secret.machines].sort().join()
  return (
    <Behind title="Secret" onBack={onBack}>
      <Thing picture={<ThingSign name="key" />} name={<code>{secret.name}</code>} />
      <Group>
        <Item label="Last used" value={used ? <><MachineFace machine={used.machine} taps />{ago(used.at)}</> : 'Never'} />
        <Item label="Added" value={dayMonth(secret.created_at)} />
      </Group>
      {here ? (
        <Group>
          <Act icon="eye" onPress={show}>{shown !== null ? 'Hide' : 'Show'}</Act>
          {shown !== null && <Item label={<code>{shown}</code>} />}
          <Act icon="pencil" opens onPress={() => setChanging(true)}>Change</Act>
        </Group>
      ) : <div className="settings-actions confirm-elsewhere"><ConfirmElsewhere url="#/settings/secrets" verb="Show or change" className="button" /></div>}
      <Group title="Allowed on">
        <Machines all={machines} had={secret.machines} picked={allowed} onChange={setAllowed} />
        {picked && <div className="settings-actions end"><PressButton className="button success" onPress={() => save('')}>Save</PressButton></div>}
      </Group>
      <Feedback text={feedback.text} />
      <Group><Act last icon="trash" onPress={() => setRemoving(true)}>Remove</Act></Group>
      {removing && <Gone name={secret.name} onClose={() => setRemoving(false)} onConfirm={remove} />}
      {changing && (
        <Behind title="New value" onBack={() => setChanging(false)}>
          <Group>
            <PasteField className="settings-input" type="password" autoComplete={NO_FILL} autoFocus placeholder="New value" aria-label={`New value for ${secret.name}`} value={value} onChange={(e) => setValue(e.target.value)} />
            <div className="settings-actions end"><PressButton className="button success" disabled={!value} onPress={() => save(value, () => setChanging(false))}>Save</PressButton></div>
          </Group>
        </Behind>
      )}
    </Behind>
  )
}

function useNewSecret(machines: string[], onAdded: () => void) {
  const [name, setName, doneName] = useTyped('secret-new-name', '')
  const [value, setValue, doneValue] = useTyped('secret-new-value', '', LIES)
  const [allowed, setAllowed, doneAllowed] = useTyped<string[]>('secret-new-on', machines.length === 1 ? [machines[0]!.toLowerCase()] : [])
  const feedback = useFeedback()
  const clean = name.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_')
  const add = () =>
    feedback.run(async () => {
      await api.addSecret({ name: clean, value, machines: allowed })
      doneName()
      doneValue()
      doneAllowed()
      onAdded()
    }, `${clean} is in the vault.`)
  return { name, setName, value, setValue, allowed, setAllowed, feedback, ready: NAME.test(clean) && !!value, add }
}

function AddSecret({ machines, onAdded }: { machines: string[]; onAdded: () => void }) {
  const { name, setName, value, setValue, allowed, setAllowed, feedback, ready, add } = useNewSecret(machines, onAdded)
  return (
    <Group title="Add a secret">
      <div className="settings-secret-edit">
        <input dir="auto" className="settings-input" {...AS_TYPED} autoCapitalize="characters" autoComplete="off" placeholder="Name, like GITHUB_TOKEN" aria-label="Name" value={name} onChange={(e) => setName(e.target.value)} />
        <PasteField className="settings-input" type="password" autoComplete={NO_FILL} placeholder="Value" aria-label="Value" value={value} onChange={(e) => setValue(e.target.value)} />
        <Machines all={machines} picked={allowed} onChange={setAllowed} />
        <div className="settings-actions">
          <PressButton className="button success" disabled={!ready} onPress={add}>
            Add
          </PressButton>
        </div>
      </div>
      <Feedback text={feedback.text} />
    </Group>
  )
}

/** The same page as one that is there has, empty. */
function NewSecretPage({ machines, onAdded, onBack }: { machines: string[]; onAdded: () => void; onBack: () => void }) {
  const { name, setName, value, setValue, allowed, setAllowed, feedback, ready, add } = useNewSecret(machines, onAdded)
  return (
    <Behind title="New secret" onBack={onBack}>
      <Group><div className="settings-secret-edit">
        <input dir="auto" className="settings-input" {...AS_TYPED} autoCapitalize="characters" autoComplete="off" placeholder="Name, like GITHUB_TOKEN" aria-label="Name" value={name} onChange={(e) => setName(e.target.value)} />
        <PasteField className="settings-input" type="password" autoComplete={NO_FILL} placeholder="Value" aria-label="Value" value={value} onChange={(e) => setValue(e.target.value)} />
      </div></Group>
      <Group title="Allowed on"><Machines all={machines} picked={allowed} onChange={setAllowed} /></Group>
      <Feedback text={feedback.text} />
      <div className="settings-actions end"><PressButton className="button success" disabled={!ready} onPress={add}>Add</PressButton></div>
    </Behind>
  )
}

export function SecretsPage() {
  const machines = useStore((d) => d.state?.machines ?? [])
  const [secrets, setSecrets] = useState<SecretInfo[] | null>(() => knownSecrets.get('') ?? null)
  useKnown(knownSecrets, '', secrets)
  const [unread, setUnread] = useState<string | null>(null)
  const load = () => {
    const viewer = store.viewerGuard()
    if (!secrets) setUnread(null)
    return api.secrets().then((r) => { if (viewer()) (setSecrets(r.secrets), setUnread(null)) }, (e) => setUnread(couldNotRead("Couldn't load your secrets.", e)))
  }
  const { here } = useConfirmers()
  const roomy = useRoomy()
  // The page behind a row that is open: a secret's, or that of a new one.
  const [behind, setBehind] = useState<{ secret: string } | 'new' | null>(null)
  const opened = behind !== null && behind !== 'new' ? secrets?.find((s) => s.name === behind.secret) : undefined
  const changed = (one?: SecretInfo) => (one ? setSecrets((list) => list?.map((x) => (x.name === one.name ? one : x)) ?? null) : load())
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => void load(), [])
  useWhenCut(load)
  if (!roomy)
    return (
      <Page title="Secrets">
        <Group note="Agents use these without seeing them.">
          {unread && <NotLoaded line reads={load} meanwhile={secrets ? null : <Outlines of="secret line" label="Loading your secrets" />}>{unread}</NotLoaded>}
          {!secrets && !unread && <Outlines of="secret line" label="Loading your secrets" />}
          {secrets?.map((s) => (
            <Item key={s.name} label={<code>{s.name}</code>} when={s.last_used && ageIn(hubNow() - s.last_used.at)} note={s.machines.length ? <MachineFaces of={s.machines} /> : 'No agent may use it'} opens={() => setBehind({ secret: s.name })} />
          ))}
        </Group>
        <Group><Act icon="plus" opens onPress={() => setBehind('new')}>Add a secret</Act></Group>
        {opened && <SecretPage secret={opened} machines={machines} onChanged={changed} onBack={() => setBehind(null)} />}
        {behind === 'new' && <NewSecretPage machines={machines} onAdded={load} onBack={() => setBehind(null)} />}
      </Page>
    )
  return (
    <Page title="Secrets">
      <Group note="Your agents use these without seeing them. Stored encrypted on your hub.">
        {unread && <NotLoaded line reads={load} meanwhile={secrets ? null : <Outlines of="secret" label="Loading your secrets" />}>{unread}</NotLoaded>}
        {!secrets && !unread && <Outlines of="secret" label="Loading your secrets" />}
        {secrets?.length === 0 && <div className="settings-item-note">No secrets yet.</div>}
        <div className="settings-list">
          {secrets?.map((s) => (
            <SecretRow key={s.name} secret={s} machines={machines} onChanged={changed} />
          ))}
        </div>
        {!here && !!secrets?.length && <div className="settings-actions confirm-elsewhere"><ConfirmElsewhere url="#/settings/secrets" verb="Show or change" className="button" /></div>}
      </Group>
      <AddSecret machines={machines} onAdded={load} />
    </Page>
  )
}
