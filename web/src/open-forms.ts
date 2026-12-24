// The forms that wait for him (src/workspace-forms.ts on the hub): the ones agents put beside their threads that nobody
// has sent, closed or dismissed, and the emails he is to check (`kind: 'email'`). Every place that counts or marks them asks here, so they agree.
import type { OpenForm } from '../../src/form-types.ts'
import type { HubState } from './api.ts'
import { openItemInWorkspace } from './board-route.ts'
import { byId, useStore } from './store.ts'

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
/** Whether one waits in this thread. */
export const useFormWaits = (thread: string): boolean => useStore((d) => openForms(d.state).some((f) => f.thread_id === thread))
/** What it asks of him: "3 questions", or "2 new questions" once he answered the rest. */
export const formAsks = ({ asks, owed }: Pick<OpenForm, 'asks' | 'owed'>) => `${owed}${owed < asks ? ' new' : ''} ${owed === 1 ? 'question' : 'questions'}`
/** Its thread, with the Workspace open at it. */
export const openForm = (form: OpenForm) => openItemInWorkspace(form.thread_id, form.id, form.v)
