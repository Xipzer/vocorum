// One account signed in on several computers, one after another: he approves each at the maker's page, and the next page opens
// by itself. No sign-in goes from one computer to another (src/sign-ins.ts); this only keeps the order and what each came to.
//
//   next ─ begin ─▶ asks ─ his answer ─▶ checks ─▶ done ─▶ the next one
//                    │                      └─▶ other, failed ─▶ it waits for him: again, or on with the next
//                    └ the app catches the answer (app feature "sign-in-page"), else he pastes the address of the last page
//
// The answer is as good as the sign-in itself for a moment: it goes to the hub and is kept nowhere here.

import { ApiError, call } from './api.ts'
import { awayNow } from './computer-away.ts'
import { inSentence } from './direction.ts'
import { failureText } from './failure.ts'
import { hubNow } from './hub-clock.ts'
import { appCan, invoke, iosApp } from './native.ts'
import { openOutside } from './outside.ts'
import { machineName, store } from './store.ts'
import { whileSeen } from './while-seen.ts'

export const SIGN_IN_FEATURE = 'sign-in'

/** `next` is also one that is off: its turn comes when it is there. `other`: approved with another account, by its id in the list. */
export type Row = { sign: 'done' | 'next' | 'asks' | 'checks' | 'other' | 'failed'; why?: string; account?: string }
type Page = { id: string; url: string; paste: boolean; until: number }
type Ended = { state: 'waiting' | 'done' | 'other' | 'failed' | 'expired'; account?: string; error?: string }
type Caught = { address?: string; refused?: true; taken?: true; ended?: 'time' | 'stopped' | 'replaced' }
export type SignInState = {
  rows: ReadonlyMap<string, Row>
  /** Whose approval is wanted now, and its page once the computer has said it. */
  at: string | null
  page: Page | null
  /** Its page was opened; the app waits for the answer itself. */
  opened: boolean
  catching: boolean
  /** Why what he pasted was not taken. */
  error: string | null
}

const PATH = '/client/usage/sign-ins'
/** How long the app holds the browser's last page for the next one (`sign_in_next`). */
const HELD_MS = 4500
/** A page that is about to end is not worth opening. */
const LEFT_MS = 2 * 60_000
const LOOK_MS = 5000

const WHY: Record<string, string> = { timeout: 'Did not answer', unsupported: 'Its Kimaki is too old', stopped: 'Not approved', failed: 'Not signed in' }
const parsed = (text: string) => (URL.canParse(text) ? new URL(text).searchParams : null)

/** Whether it can be what the browser ended on: the whole address of the last page, or Claude's code with its mark. */
export const looksWhole = (text: string) => { const q = parsed(text.trim()); return q ? q.has('code') || q.has('error') : /^[\w-]{16,}#[\w-]{8,}$/.test(text.trim()) }
/** The mark of another computer's page is in it: that one was closed or is done. */
export const ofAnother = (text: string, url: string) => {
  const given = parsed(text.trim())?.get('state') ?? /#([\w-]+)$/.exec(text.trim())?.[1], own = parsed(url)?.get('state')
  return Boolean(given && own && given !== own)
}

export class SignInRun {
  state: SignInState
  private tells = new Set<() => void>()
  private begun = new Map<string, Promise<Page | { error: string }>>()
  /** Asked, and not there although the hub thought so. */
  private missed = new Set<string>()
  private over = false
  private caughtAt = 0
  private app = appCan('sign-in-page')
  private offs: Array<() => void> = []

  constructor(private account: string, private readonly machines: string[], signedIn: string[]) {
    this.state = { rows: new Map(machines.map((m) => [m, { sign: signedIn.includes(m) ? 'done' : 'next' }])), at: null, page: null, opened: false, catching: false, error: null }
  }

  subscribe = (tell: () => void) => { this.tells.add(tell); return () => { this.tells.delete(tell) } }
  private set(next: Partial<SignInState>) { this.state = { ...this.state, ...next }; for (const tell of this.tells) tell() }
  private row(machine: string, row: Row, next: Partial<SignInState> = {}) { this.set({ ...next, rows: new Map(this.state.rows).set(machine, row) }) }

  /** The one whose turn comes, if one can be asked now. */
  next = () => this.machines.find((m) => this.state.rows.get(m)!.sign === 'next' && !awayNow(m) && !this.missed.has(m))

  start() {
    this.offs.push(
      store.onEvent((type, d: { id?: string } | null) => { if (type === 'RESYNC' || (type === 'SIGN_IN' && d?.id === this.state.page?.id)) void this.look() }),
      whileSeen(() => void this.look(), LOOK_MS),
    )
    this.on()
  }

  /** What is signed in stays; what is open is closed, here and on the computers. */
  stop() {
    if (this.over) return
    this.over = true
    for (const off of this.offs) off()
    if (this.state.catching) void invoke('sign_in_stop').catch(() => {})
    for (const page of this.begun.values()) void page.then((p) => { if ('id' in p) void call(`${PATH}/${p.id}`, { method: 'DELETE' }).catch(() => {}) })
    this.begun.clear()
  }

  /** On with the next one that is there. */
  on = () => { const m = this.next(); if (m) void this.ask(m); else this.set({ at: null, page: null, catching: false, opened: false }) }
  again = (machine: string) => { this.missed.delete(machine); this.begun.delete(machine); void this.ask(machine) }

  private begin(machine: string) {
    const had = this.begun.get(machine)
    if (had) return had
    const page = call<Page | { error: string }>(PATH, { method: 'POST', json: { account: this.account, machine }, limit: 40_000 }).catch((e: unknown) => ({ error: failureText(e, 'Not signed in') }))
    this.begun.set(machine, page)
    // Stopped while the computer was still asked for its page.
    void page.then((p) => { if (this.over && 'id' in p) void call(`${PATH}/${p.id}`, { method: 'DELETE' }).catch(() => {}) })
    return page
  }

  private async ask(machine: string) {
    this.row(machine, { sign: 'asks' }, { at: machine, page: null, opened: false, catching: false, error: null })
    const early = this.begun.has(machine)
    let page = await this.begin(machine)
    // Asked while another was approved: that can be long ago, and what kept it then may be over.
    if (early && !this.over && ('error' in page || page.until - hubNow() < LEFT_MS)) { this.begun.delete(machine); page = await this.begin(machine) }
    if (this.over || this.state.at !== machine) return
    if ('error' in page) {
      this.begun.delete(machine)
      if (page.error === 'offline') { this.missed.add(machine); this.row(machine, { sign: 'next' }) } else this.row(machine, { sign: 'failed', why: WHY[page.error] ?? page.error })
      return this.on()
    }
    this.set({ page })
    // The next computer says its page while he still approves this one.
    const after = this.next()
    if (after) void this.begin(after)
    // In a browser a page opens only in the moment of a press; without one he has the button.
    if (this.app || iosApp() || navigator.userActivation?.isActive) this.open()
  }

  /** The maker's page for the computer whose turn it is. */
  open = () => {
    const { at, page } = this.state
    if (!at || !page) return
    this.set({ opened: true })
    if (!this.app) return void openOutside(page.url)
    const args = { url: page.url, computer: machineName(at) }, mine = () => !this.over && this.state.page?.id === page.id
    const fresh = () => invoke<Caught>('sign_in_page', args), held = Date.now() - this.caughtAt < HELD_MS
    this.caughtAt = 0
    this.set({ catching: true })
    void (held ? invoke<Caught>('sign_in_next', args).then((c) => (c.ended === 'stopped' && mine() ? fresh() : c), fresh) : fresh()).then((caught) => {
      if (!mine()) return
      if (!caught.address) return this.set({ catching: false })
      this.caughtAt = Date.now()
      void this.answer(caught.address)
    }, () => {
      // Not one this app opens (a new maker, the hub of someone else): as in a browser from here on.
      this.app = false
      if (mine()) this.set({ catching: false, opened: false })
    })
  }

  answer = async (text: string) => {
    const { at, page } = this.state
    if (!at || !page || this.state.rows.get(at)?.sign !== 'asks') return
    if (ofAnother(text, page.url)) return this.set({ error: `That is not the page for ${inSentence(machineName(at))}`, catching: false })
    const said = call<Ended>(`${PATH}/${page.id}/answer`, { method: 'POST', json: { answer: text.trim() }, limit: 40_000 })
    // He refused it there: his computer is told, and nothing else is to come.
    if (parsed(text.trim())?.has('error')) { void said.catch(() => {}); return this.end(at, page, { state: 'failed', error: 'stopped' }) }
    this.row(at, { sign: 'checks' }, { error: null })
    try {
      const reply = await said
      if (reply.state === 'waiting' && reply.error) this.row(at, { sign: 'asks' }, { catching: false, error: `${inSentence(machineName(at))} did not answer. Try again.` })
      else this.end(at, page, reply)
    } catch (e) {
      // Handed on before: how it ended comes by itself.
      if (e instanceof ApiError && e.status === 409) return
      if (this.state.page?.id === page.id) this.row(at, { sign: 'asks' }, { catching: false, error: failureText(e, 'Not handed on.') })
    }
  }

  // Approved in a browser on that computer itself, or ended while this device slept.
  private async look() {
    const { at, page } = this.state
    if (this.over || !at || !page) return
    const now = await call<Ended>(`${PATH}/${page.id}`).catch((e: unknown): Ended | null => (e instanceof ApiError && e.status === 404 ? { state: 'expired' } : null))
    if (now) this.end(at, page, now)
  }

  private end(machine: string, page: Page, { state, account, error }: Ended) {
    if (this.over || state === 'waiting' || this.state.page?.id !== page.id) return
    this.begun.delete(machine)
    const clear = { page: null, catching: false, opened: false, error: null }
    if (state === 'done') {
      // A login that was signed out everywhere has another id once it is known whose it is.
      if (account) this.account = account
      this.row(machine, { sign: 'done', ...(!account && { why: 'It does not say which account' }) }, clear)
      return this.on()
    }
    this.row(machine, state === 'other' ? { sign: 'other', ...(account && { account }) } : { sign: 'failed', why: state === 'expired' ? 'Took too long' : WHY[error ?? 'failed'] ?? error }, { ...clear, at: null })
  }
}
