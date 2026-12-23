// Settings, Secrets: passwords and keys stored once on the hub, which agents use by name and never
// see. Names and uses are listed freely; a value is shown or changed only after a fresh passkey
// (in the app, Face ID, Touch ID or Windows Hello). See docs/secrets-vault.md.

import { useEffect, useState } from 'react'
import { api, type SecretInfo } from './api.ts'
import { appCan, confirmSecretInApp, native } from './native.ts'
import { ConfirmElsewhere, useConfirmers } from './elsewhere.tsx'
import { confirmed as stepUp } from './step-up.ts'
import { Confirm, Feedback, Group, Item, Page, useFeedback } from './SettingsKit.tsx'
import { FormError } from './ErrorNote.tsx'
import { because } from './failure.ts'
import { knownSecrets, useKnown, useWhenBack } from './known.ts'
import { Outlines } from './LoadingRows.tsx'
import { Switch } from './Switch.tsx'
import { machineName, store, useStore } from './store.ts'
import { dateTime } from './text.ts'

const NAME = /^[A-Z][A-Z0-9_]{0,63}$/
const ago = (ms: number) => dateTime(ms)

// A fresh passkey for one action on one secret, then the call itself.
async function confirmed<T>(name: string, action: 'reveal' | 'change', body: Record<string, unknown> = {}): Promise<T> {
  // An app from before the general confirm (no `step-up`) still has its own for secrets.
  if (native && !appCan('step-up')) return (await confirmSecretInApp(name, action, body)) as T
  const route = `/client/secrets/${name}`
  return stepUp<T>(`${route}/confirm`, { action }, action === 'reveal' ? { route: `${route}/reveal`, method: 'POST' } : { route, method: 'PUT', body })
}

// `had`: what the secret allows already, so that one that is gone can be taken off.
function Machines({ all, had = [], picked, onChange }: { all: string[]; had?: string[]; picked: string[]; onChange: (machines: string[]) => void }) {
  const gone = had.filter((m) => !all.some((a) => a.toLowerCase() === m))
  if (all.length + gone.length === 0) return <div className="settings-item-note">No machines yet: add one, then allow it here.</div>
  return (
    <>
      {[...all, ...gone].map((m) => {
        const label = `Agents on ${machineName(m)} may use it`
        return <Item key={m} label={label} note={gone.includes(m) ? 'No longer connected to this hub' : undefined}>
          <Switch label={label} checked={picked.includes(m.toLowerCase())} onChange={(on) => onChange(on ? [...picked, m.toLowerCase()] : picked.filter((p) => p !== m.toLowerCase()))} />
        </Item>
      })}
    </>
  )
}

function SecretRow({ secret, machines, onChanged }: { secret: SecretInfo; machines: string[]; onChanged: (list?: SecretInfo) => void }) {
  const [shown, setShown] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [value, setValue] = useState('')
  const [allowed, setAllowed] = useState(secret.machines)
  const feedback = useFeedback()
  const { here } = useConfirmers()
  const last = secret.last_used ? `Last used ${ago(secret.last_used.at)} on ${machineName(secret.last_used.machine)}` : 'Never used'
  const where = secret.machines.length ? `Agents on ${secret.machines.map(machineName).join(', ')}` : 'No agent may use it yet'
  if (removing)
    return (
      <div className="settings-list-row">
        <Confirm text={`Remove ${secret.name}? Agents can no longer use it.`} action="Remove" onCancel={() => setRemoving(false)} onConfirm={() => void feedback.run(() => api.removeSecret(secret.name).then(() => onChanged()))} />
      </div>
    )
  return (
    <div className="settings-list-row settings-secret">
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
            <input className="settings-input" type="password" autoComplete="off" placeholder="New value (leave empty to keep it)" aria-label={`New value for ${secret.name}`} value={value} onChange={(e) => setValue(e.target.value)} />
            <Machines all={machines} had={secret.machines} picked={allowed} onChange={setAllowed} />
            <div className="settings-actions">
              <button className="button small" onClick={() => setEditing(false)}>
                Cancel
              </button>
              <button
                className="button small success"
                onClick={() =>
                  void feedback.run(async () => {
                    onChanged(await confirmed<SecretInfo>(secret.name, 'change', { ...(value && { value }), machines: allowed }))
                    setEditing(false)
                    setValue('')
                  }, 'Saved.')
                }
              >
                Save
              </button>
            </div>
          </div>
        )}
        <Feedback text={feedback.text} />
      </div>
      {!editing && (
        <div className="settings-actions">
          {here && <><button className="button small" onClick={() => (shown !== null ? setShown(null) : void feedback.run(async () => setShown((await confirmed<{ value: string }>(secret.name, 'reveal')).value)))}>
            {shown !== null ? 'Hide' : 'Show'}
          </button>
          <button className="button small" onClick={() => (setAllowed(secret.machines), setEditing(true))}>
            Change
          </button></>}
          <button className="button small soft-danger" onClick={() => setRemoving(true)}>
            Remove
          </button>
        </div>
      )}
    </div>
  )
}

function AddSecret({ machines, onAdded }: { machines: string[]; onAdded: () => void }) {
  const [name, setName] = useState('')
  const [value, setValue] = useState('')
  const [allowed, setAllowed] = useState<string[]>(machines.length === 1 ? [machines[0]!.toLowerCase()] : [])
  const feedback = useFeedback()
  const clean = name.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_')
  const add = () =>
    void feedback.run(async () => {
      await api.addSecret({ name: clean, value, machines: allowed })
      setName('')
      setValue('')
      onAdded()
    }, `${clean} is in the vault.`)
  return (
    <Group title="Add a secret" note="Use the name your tools expect, like GITHUB_TOKEN.">
      <div className="settings-secret-edit">
        <input className="settings-input" autoComplete="off" spellCheck={false} placeholder="NAME" aria-label="Name" value={name} onChange={(e) => setName(e.target.value)} />
        <input className="settings-input" type="password" autoComplete="off" placeholder="Value" aria-label="Value" value={value} onChange={(e) => setValue(e.target.value)} />
        <Machines all={machines} picked={allowed} onChange={setAllowed} />
        <div className="settings-actions">
          <button className="button small success" disabled={!NAME.test(clean) || !value} onClick={add}>
            Add
          </button>
        </div>
      </div>
      <Feedback text={feedback.text} />
    </Group>
  )
}

export function SecretsPage() {
  const machines = useStore((d) => d.state?.machines ?? [])
  const [secrets, setSecrets] = useState<SecretInfo[] | null>(() => knownSecrets.get('') ?? null)
  useKnown(knownSecrets, '', secrets)
  const [unread, setUnread] = useState<string | null>(null)
  const load = () => {
    const viewer = store.viewerGuard()
    setUnread(null)
    void api.secrets().then((r) => { if (viewer()) setSecrets(r.secrets) }, (e) => setUnread(because("Couldn't load your secrets.", e)))
  }
  useWhenBack(Boolean(unread), load)
  const { here } = useConfirmers()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, [])
  return (
    <Page title="Secrets">
      <Group note="Your agents use these without seeing them. Stored encrypted on your hub.">
        {unread && <FormError className="settings-feedback bad" retry={load}>{unread}</FormError>}
        {!secrets && !unread && <Outlines of="setting" rows={1} label="Loading your secrets" />}
        {secrets?.length === 0 && <div className="settings-item-note">No secrets yet.</div>}
        <div className="settings-list">
          {secrets?.map((s) => (
            <SecretRow key={s.name} secret={s} machines={machines} onChanged={(changed) => (changed ? setSecrets((list) => list?.map((x) => (x.name === changed.name ? changed : x)) ?? null) : load())} />
          ))}
        </div>
        {!here && !!secrets?.length && <div className="settings-actions confirm-elsewhere"><ConfirmElsewhere url="#/settings/secrets" verb="Show or change" className="button small" /></div>}
      </Group>
      <AddSecret machines={machines} onAdded={load} />
    </Page>
  )
}
