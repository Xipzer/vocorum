// A Briefing as a form that waits for its reader (workspace-forms.ts).
export type FormWhy = 'replaced' | 'not needed'
/** `asks`: its questions; `owed`: those no earlier send of it answered or skipped. `quiet`: from before forms waited. */
export type ItemForm = { v: number; briefing: string; asks: number; owed: number; state: 'open' | 'quiet' | 'sent' | 'closed'; why?: FormWhy; dismissed?: true }
export type OpenForm = { thread_id: string; id: string; title: string; machine: string; v: number; asks: number; owed: number; at: string; /** An email to check (workspace-mail.ts), not a form. */ kind?: typeof MAIL_KIND; /** That email may have gone: he is asked whether it did. */ unsure?: true }

/** What it asks of him: "3 questions", or "2 new questions" once he answered the rest. */
export const formAsks = ({ asks, owed }: Pick<OpenForm, 'asks' | 'owed'>) => `${owed}${owed < asks ? ' new' : ''} ${owed === 1 ? 'question' : 'questions'}`

/** What an alert about a form names it by: no message's id. */
export const formAbout = (form: Pick<OpenForm, 'thread_id' | 'id'>) => `form ${form.thread_id} ${form.id}`
export const formOf = (about: string) => { const [kind, thread, id] = about.split(' '); return kind === 'form' && thread && id ? { thread, id } : null }

// An email that waits for the owner's press (workspace-mail.ts).
export const MAIL_KIND = 'email'
// This long after his press its machine should have said what became of it: from then on he may say it himself.
export const MAIL_LATE_MS = 120_000
// This long after it nothing started for that press can still be sending: a minute to start, three for the mail program
// (Kimaki's SEND_MS), and some to spare. Only then can "It was not sent" be true for good, whatever its machine does.
export const MAIL_OVER_MS = 300_000
export type MailState = 'waiting' | 'sending' | 'changing' | 'unsure' | 'sent' | 'bounced' | 'refused' | 'replaced'
export type MailPerson = { address: string; name?: string; /** No mail with this address was found in the mailbox. */ new?: true }
export type MailFile = { name: string; size: number; content_type: string; url: string }
/** What goes out, whole, as the mailbox's own program words it. `quote`: the mail program adds the earlier mail below. */
export type MailDraft = { mailbox: string; from: string; reply_to?: string; to: MailPerson[]; cc: MailPerson[]; subject: string; text: string; quote?: true; why?: string; answers?: { from: string; at: string; subject: string }; files: Array<Omit<MailFile, 'url'>> }
export type ItemMail = { v: number; hash: string; state: MailState; files: MailFile[]; note?: string; words?: string; pressed_at?: string }
