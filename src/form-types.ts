// A Briefing as a form that waits for its reader (workspace-forms.ts).
export type FormWhy = 'replaced' | 'not needed'
/** `asks`: its questions; `owed`: those no earlier send of it answered or skipped. `quiet`: from before forms waited. */
export type ItemForm = { v: number; briefing: string; asks: number; owed: number; state: 'open' | 'quiet' | 'sent' | 'closed'; why?: FormWhy; dismissed?: true }
export type OpenForm = { thread_id: string; id: string; title: string; machine: string; v: number; asks: number; owed: number; at: string }
