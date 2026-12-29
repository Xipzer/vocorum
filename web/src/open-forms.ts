// The forms that wait for him (src/workspace-forms.ts on the hub): the ones agents put beside their threads that nobody
// has sent, closed or dismissed, and the emails he is to check (`kind: 'email'`). Every place that counts or marks them asks here, so they agree.
import { MAIL_KIND, type OpenForm } from '../../src/form-types.ts'
import type { HubState } from './api.ts'
import { openItemInWorkspace } from './board-route.ts'
import { useSyncExternalStore } from 'react'
import { byId, store, useStore } from './store.ts'

const NONE: OpenForm[] = []
const read = new WeakMap<OpenForm[], { threads: HubState['threads']; forms: OpenForm[] }>()
// One in a thread closed meanwhile waits for nobody: it takes no answers there. An email that may have gone still does.
export function openForms(state: HubState | null | undefined): OpenForm[] {
  if (!state?.forms?.length) return NONE
  let kept = read.get(state.forms)
  if (!kept || kept.threads !== state.threads) {
    const forms = state.forms.filter((f) => f.unsure || !byId(state.threads, f.thread_id)?.thread_metadata?.archived)
    const same = kept?.forms.length === forms.length && kept.forms.every((f, i) => f === forms[i])
    read.set(state.forms, kept = { threads: state.threads, forms: same ? kept!.forms : forms })
  }
  return kept.forms
}

/** All of them, oldest first; none on a hub from before it kept them. */
export const useOpenForms = (): OpenForm[] => useStore((d) => openForms(d.state))
// Every row of the lists asks, and forms change seldom: the rows share one listener on the store.
const rows = new Set<() => void>()
let stop: (() => void) | undefined, last = NONE
function onForms(row: () => void) {
  rows.add(row)
  if (!stop) {
    last = openForms(store.data.state)
    stop = store.subscribe(() => {
      const now = openForms(store.data.state)
      if (now === last) return
      last = now
      for (const told of rows) told()
    })
  }
  return () => {
    rows.delete(row)
    if (!rows.size) { stop?.(); stop = undefined }
  }
}
/** The one that waits in this thread, if one does. */
export const formIn = (thread: string | undefined) => (thread ? openForms(store.data.state).find((f) => f.thread_id === thread) : undefined)
export const useFormWaits = (thread: string): boolean => useSyncExternalStore(onForms, () => Boolean(formIn(thread)))
/** What it asks of him: "3 questions", or "2 new questions" once he answered the rest. */
export const formAsks = ({ asks, owed }: Pick<OpenForm, 'asks' | 'owed'>) => `${owed}${owed < asks ? ' new' : ''} ${owed === 1 ? 'question' : 'questions'}`
/** The same as a sentence that its thread ends: "has 3 questions for you in". */
export const formDid = (form: OpenForm) => form.kind !== MAIL_KIND ? `has ${formAsks(form)} for you in` : form.unsure ? 'asks whether an email was sent in' : 'has an email for you to check in'
/** The name of the thread it stands beside. */
export const formThread = (d: typeof store.data, form: OpenForm) => d.sessions[form.thread_id]?.title ?? (d.state && byId(d.state.threads, form.thread_id)?.name) ?? form.title
/** Its thread, with the Workspace open at it. */
export const openForm = (form: OpenForm) => openItemInWorkspace(form.thread_id, form.id, form.v)
