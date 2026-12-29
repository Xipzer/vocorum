// Which rules of our stylesheets met anything, over a whole walk of the app (edges-walk.browser.test.ts). Only those that name a
// step from one element to the next (`>`, `+`, `~`) or a place among its siblings (`:first-child`): a part put in between, or a
// line put before, ends them without a word, and what they said is gone from the page.
import fs from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright-core'
import type { Unseen } from './unseen-rules.ts'

export type Met = {
  /** Where the rule met something first, as the page was looked at; null: nowhere. */ met: string | null
  /** Where it met something, or would have but for a state, between two looks: a part that is there for a moment, or not in every walk. */ passing: string | null
  /** Where it would have, had what it names been in the state it asks for ([aria-selected], [data-on], :disabled): the parts stand as it says. */ still: string | null
  /** Where all that it names was there, only not one right in the other or first in its place: what a part put in between leaves. */ loose: string | null
}
export type MetRules = { rules: Map<string, Met>; /** Every class that was on the page as it was looked at, not only for a moment on the way there. */ classes: Set<string>; /** Before anything is opened on a page. */ watch: (p: Page) => Promise<void>; /** All that is there now. */ look: (p: Page, where: string) => Promise<void> }

/** For a script in the page: a selector in its parts, and as the page would have to be built for it, whoever points at it. */
export const SELECTORS = `  const split = (list, by) => { const out = []; let deep = 0, from = 0; for (let i = 0; i < list.length; i++) { const c = list[i]; if (c === '\\\\') i++; else if (c === '(' || c === '[') deep++; else if (c === ')' || c === ']') deep--; else if (deep === 0 && c === by) { out.push(list.slice(from, i)); from = i + 1 } } return [...out, list.slice(from)].map((x) => x.trim()) }
  // What a pointer, a key or the browser itself makes of an element, and what is drawn of it, are no part of how the page is built.
  const NOW = /^:(hover|active|focus|focus-visible|focus-within|visited|link|any-link|autofill|-webkit-autofill|fullscreen|-webkit-full-screen|playing|paused|user-invalid|user-valid|read-write|read-only)$/
  const PLACE = /^:(first-child|last-child|only-child|nth-child|nth-last-child|first-of-type|last-of-type|nth-of-type|only-of-type)$/
  const STATE = /^:(disabled|enabled|checked|indeterminate|empty|placeholder-shown|default|required|optional|valid|invalid|in-range|out-of-range|target|popover-open|open|modal)$/
  const INPUT = [':where([data-hover="all"] *, [data-hover] :not(.message, .message *))', ':where([data-hover="all"] *)', ':where([data-keys] *, :read-write)', ':where([data-keys] *)', ':where(:read-write)']
  // As it is written; or without the state its parts are in (still), or (loose) with every step and every place left out as well.
  const plain = (selector, still, loose) => {
    for (const one of INPUT) selector = selector.split(one).join('')
    let out = '', part = ''
    // What the root says of the device and the app is no part of how a page is built.
    const put = () => { out += /^(html|:root|:where\\((html|:root)\\))/.test(part) || /^:where\\(\\[data-motion/.test(part) ? 'html' : part || '*'; part = '' }
    for (let i = 0; i < selector.length;) {
      const c = selector[i]
      if (c === ':') {
        let end = i + 1
        if (selector[end] === ':') end++
        while (end < selector.length && /[\\w-]/.test(selector[end])) end++
        const called = selector.slice(i, end)
        let args = null
        if (selector[end] === '(') { let deep = 1, at = end + 1; while (deep) { if (selector[at] === '(') deep++; if (selector[at] === ')') deep--; at++ } args = selector.slice(end + 1, at - 1); end = at }
        i = end
        if (called.startsWith('::') || /^:(before|after|first-letter|first-line)$/.test(called)) continue
        if (NOW.test(called) || (still && STATE.test(called))) { part ||= '*'; continue }
        if (PLACE.test(called)) { part ||= loose ? '*' : ''; if (!loose) part += called + (args === null ? '' : '(' + args + ')'); continue }
        if (args === null) { part += called; continue }
        if (/^:(lang|dir|state)$/.test(called)) { part += called + '(' + args + ')'; continue }
        const all = split(args, ',')
        if (called === ':not') {
          // The build gives the name along: \`.row:not(.row:hover)\`.
          const left = all.filter((a) => !/^[^\\s>+~()]*:(hover|active|focus[\\w-]*)$/.test(a) && !(still && (STATE.test(a) || /^(\\[[^\\]]*\\])+$/.test(a))) && !(loose && /^:(first|last|only|nth)-/.test(a)))
          if (left.length) part += ':not(' + left.map((a) => plain(a, false, false)).join(', ') + ')'
          else part ||= '*'
          continue
        }
        part += called + '(' + all.map((a) => { const step = /^[>+~]\\s*/.exec(a)?.[0] ?? ''; return (loose ? (step ? (step[0] === '>' ? '' : '~ ') : '') : step) + plain(a.slice(step.length), still, loose) }).join(', ') + ')'
        continue
      }
      if (/[\\s>+~]/.test(c)) {
        let end = i
        while (end < selector.length && /[\\s>+~]/.test(selector[end])) end++
        const step = selector.slice(i, end).trim()
        i = end
        if (end >= selector.length && !step) break
        put()
        out += !step ? ' ' : loose ? (step === '>' ? ' ' : ' ~ ') : ' ' + step + ' '
        continue
      }
      if (c === '[') { let end = i, quote = ''; do { const d = selector[end]; if (quote) { if (d === quote) quote = '' } else if (d === '"' || d === "'") quote = d; end++ } while (selector[end - 1] !== ']' || quote); if (still) part ||= '*'; else part += selector.slice(i, end); i = end; continue }
      if (c === '\\\\') { part += selector.slice(i, i + 2); i += 2; continue }
      part += c; i++
    }
    put()
    return out
  }`

/** Runs in the page: reads the sheets once, then asks for the rules still open, a few at a time, whenever something changed. */
const reader = `(() => {
  if (window.metRules) return
  ${SELECTORS}
  const all = []
  const read = (list, media, around) => {
    for (const rule of list) {
      const kind = rule.constructor.name
      if (kind === 'CSSMediaRule') read(rule.cssRules, [...media, rule.media.mediaText], around)
      else if (kind === 'CSSSupportsRule') { if (CSS.supports(rule.conditionText)) read(rule.cssRules, media, around) }
      else if (kind === 'CSSContainerRule') read(rule.cssRules, [...media, '@container ' + rule.conditionText], around)
      else if (kind === 'CSSLayerBlockRule') read(rule.cssRules, media, around)
      else if (kind === 'CSSStyleRule') {
        const own = split(rule.selectorText, ',').flatMap((one) => around.length ? around.map((up) => one.includes('&') ? one.replaceAll('&', up) : up + ' ' + one) : [one])
        for (const one of rule.style.length ? own : []) if (/[>+~]|:(first|last|only|nth)-/.test(one.replace(/\\[[^\\]]*\\]/g, ''))) all.push({ key: (media.length ? '@media ' + media.join(' and ') + ' ' : '') + one, media, one })
        if (rule.cssRules.length) read(rule.cssRules, media, own)
      }
    }
  }
  for (const sheet of document.styleSheets) { try { if (sheet.href && !sheet.href.includes('terminal-widget')) read(sheet.cssRules, [], []) } catch {} }
  if (!all.length) return
  const seen = new Set(), rules = all.filter((r) => !seen.has(r.key) && seen.add(r.key))
  for (const r of rules) { r.is = plain(r.one, false, false); r.still = plain(r.one, true, false); r.like = plain(r.one, true, true) }
  const had = window.metRulesHad ?? {}
  let left = rules.filter((r) => !had[r.key]), passed = rules.filter((r) => had[r.key] === 4)
  const news = {}
  const fits = (media) => media.every((m) => m.startsWith('@container') || matchMedia(m).matches)
  const there = (q) => { try { return !!document.querySelector(q) } catch (error) { return 'not to be read: ' + q } }
  const ask = (some, looked) => { const now = new Map(); for (const r of some) {
    const at = r.media.join('&'); if (!now.has(at)) now.set(at, fits(r.media)); if (!now.get(at)) continue
    const met = there(r.is)
    if (typeof met === 'string') { news[r.key] = met; r.done = true; continue }
    if (!looked && (met || there(r.still) === true)) { news[r.key] = 4; r.done = true; passed.push(r); continue }
    if (met) { news[r.key] = 5; r.done = true; continue }
    if (!r.stood && there(r.still) === true) { news[r.key] = 2; r.stood = true }
    if (!r.stood && !r.near && there(r.like) === true) { news[r.key] = 1; r.near = true }
  } }
  const known = new Set(window.classesHad ?? [])
  const dressed = () => { const fresh = []; for (const el of document.querySelectorAll('[class]')) for (const c of el.classList) if (!known.has(c)) { known.add(c); fresh.push(c) } return fresh }
  const tell = (classes) => { const all = { rules: Object.assign({}, news), classes }; for (const k in news) delete news[k]; left = left.filter((r) => !r.done); return all }
  let from = 0, dirty = true
  new MutationObserver(() => { dirty = true; from = 0 }).observe(document, { subtree: true, childList: true, attributes: true })
  setInterval(() => {
    if (!dirty) return
    const until = performance.now() + 12
    while (from < left.length && performance.now() < until) { ask(left.slice(from, from + 20)); from += 20 }
    if (from < left.length) return
    dirty = false; from = 0
    const all = tell([])
    if (Object.keys(all.rules).length) window.metRulesSaid(JSON.stringify(all)).catch(() => {})
  }, 120)
  const again = (r) => {
    if (!fits(r.media)) return true
    if (there(r.is)) { news[r.key] = 5; return false }
    if (!r.stood && there(r.still) === true) { news[r.key] = 2; r.stood = true }
    return true
  }
  window.metRules = { keys: () => rules.map((r) => r.key), now: () => { ask(left, true); passed = passed.filter(again); return tell(dressed()) } }
})()`

export function metRules(): MetRules {
  const rules = new Map<string, Met>(), classes = new Set<string>(), at = new WeakMap<Page, string>()
  const note = (said: { rules: Record<string, number | string>; classes: string[] }, where: string) => {
    for (const one of said.classes) classes.add(one)
    for (const [key, how] of Object.entries(said.rules)) {
      const one = rules.get(key) ?? { met: null, passing: null, still: null, loose: null }
      rules.set(key, one)
      if (typeof how === 'string') throw new Error(how)
      if (how === 5) one.met ??= where; else if (how === 4) one.passing ??= where; else if (how === 2) one.still ??= where; else one.loose ??= where
    }
  }
  return {
    rules,
    classes,
    watch: async (p) => {
      at.set(p, 'its start')
      await p.exposeFunction('metRulesSaid', (said: string) => note(JSON.parse(said), at.get(p)!))
      // What was met already is not asked for again.
      await p.addInitScript((had) => Object.assign(window, had), { metRulesHad: Object.fromEntries([...rules].flatMap(([key, one]) => one.met ? [[key, 5]] : one.passing ? [[key, 4]] : [])), classesHad: [...classes] })
      await p.addInitScript(`addEventListener('load', () => { ${reader} })`)
    },
    look: async (p, where) => {
      at.set(p, where)
      await p.evaluate(reader)
      const said = await p.evaluate(() => { const own = (window as unknown as { metRules?: { keys(): string[]; now(): { rules: Record<string, number>; classes: string[] } } }).metRules; return own ? { keys: own.keys(), now: own.now() } : null })
      if (!said) return
      for (const key of said.keys) if (!rules.has(key)) rules.set(key, { met: null, passing: null, still: null, loose: null })
      note(said.now, where)
    },
  }
}

const classesOf = (rule: string) => [...rule.replace(/^@media .*?\) (?=[.:[a-z#&*])/, '').replace(/\[[^\]]*\]/g, '').matchAll(/\.(-?[a-zA-Z_][\w-]*)/g)].map((m) => m[1]!)
/** Whether a rule stands in a stylesheet of the app itself: every class it names is in one. What an extension brings along has pages this walk does not open. */
export function appRules(dir = path.resolve(import.meta.dirname, '../web/src')): (rule: string) => boolean {
  const named = new Set<string>()
  for (const file of fs.readdirSync(dir, { recursive: true, encoding: 'utf8' })) if (file.endsWith('.css')) for (const [, name] of fs.readFileSync(path.join(dir, file), 'utf8').matchAll(/\.(-?[a-zA-Z_][\w-]*)/g)) named.add(name!)
  return (rule) => classesOf(rule).every((name) => named.has(name))
}

/** The rules that met nothing and have no line in the list of what the walk does not show; and the lines that name no rule. */
export function cutOff({ rules, classes }: Pick<MetRules, 'rules' | 'classes'>, unseen: readonly Unseen[]): { rules: string[]; lines: string[] } {
  const all = [...rules].map(([rule, one]) => ({ rule, own: classesOf(rule), open: !one.met && !one.passing && !one.still }))
  const names = ([part]: Unseen, one: (typeof all)[number]) => typeof part === 'string' ? one.own.includes(part) : part.test(one.rule)
  return {
    rules: all.filter((one) => one.open && !unseen.some((line) => names(line, one) && !(typeof line[0] === 'string' && classes.has(line[0])))).map((one) => one.rule),
    lines: unseen.filter((line) => !all.some((one) => names(line, one))).map(([part]) => String(part)),
  }
}
