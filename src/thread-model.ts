// The model a thread's agent runs on, read from what its bot already posts (oldest first):
//   "-# *using anthropic/claude-opus-5-5 high ⋅ build*"       a run starts: provider, model, level, agent
//   "Model set for this session:\n…\n`provider/model (level)`" /model: the model of its next step
//   "-# Switched model to Claude Opus 5.5 (high)"              its friendly name
//   "-# *main ⋅ 2m 30s ⋅ 31% ⋅ claude-opus-5-5#high ⋅ plan*"  a run ends: model, level, agent
// The newest of these says which model; a line with a provider names its provider.

export type ThreadModel = {
  id: string
  provider?: string
  effort?: string
  agent?: string
  name?: string
  // Set by /model after its last run: the model of the next step, not yet run.
  next?: true
}

type Seen = { id: string; provider?: string; effort?: string; agent?: string; name?: string; next?: true }

// The one reading of Kimaki's model lines, for the hub (a thread's model) and the app (the run
// footer's chip, the /model receipt): web/src/ModelBadge.tsx imports these.

const USING = /^-# \*using ([\w.\-:]+)\/([\w.\-:/]+?)(?: ([\w-]+))?(?: ⋅ ([\w.\-]+))?\*\s*$/
/** The first item of that line, for the app: "using provider/model level". */
export function usingItem(item: string) {
  const m = USING.exec(`-# *${item}*`)
  return m && { id: m[2]!, effort: m[3] }
}

/** A model id as people write it: claude-opus-5-5 is Claude Opus 5.5, gpt-6.2-astra GPT-6.2 Astra; a router's vendor/model
 *  is the model. */
export function modelName(model: Pick<ThreadModel, 'id' | 'name'>) {
  if (model.name) return model.name
  const id = model.id.slice(model.id.lastIndexOf('/') + 1)
  const gpt = /^gpt-(\d+(?:\.\d+)*)(?:-([a-z][a-z\d-]*))?$/i.exec(id)
  if (gpt) return `GPT-${gpt[1]}${gpt[2] ? ' ' + gpt[2].split('-').map(cap).join(' ') : ''}`
  const glm = /^glm-(.+)$/i.exec(id)
  if (glm) return `GLM-${glm[1]!.split('-').map(cap).join(' ')}`
  const named = /^(claude|gemini|grok|mistral|deepseek|kimi|llama)-(.+)$/i.exec(id)
  if (!named) return id
  // Trailing number parts are a version, opus-5-5 is Opus 5.5; the day it was made is not.
  const words = named[2]!.replace(/-\d{8}$/, '').split('-')
  const version: string[] = []
  while (words.length && /^\d+$/.test(words.at(-1)!)) version.unshift(words.pop()!)
  return [/^deepseek$/i.test(named[1]!) ? 'DeepSeek' : cap(named[1]!), ...words.map(cap), version.join('.')].filter(Boolean).join(' ')
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

const ELAPSED = /^(?:\d+h\s*)?(?:\d+m\s*)?(?:<?\d+(?:\.\d+)?s)?$/

/** A run footer's items ("main", "2m 30s", "31%", "model#level", "agent"): where the model is and what it says. */
export function footerItems(items: string[]): { at: number; id: string; effort?: string; source: string; agent?: string } | null {
  const elapsed = items.findIndex((v) => ELAPSED.test(v) && /\d/.test(v))
  if (elapsed < 0) return null
  const at = elapsed + (/^\d+(?:\.\d+)?%$/.test(items[elapsed + 1] ?? '') ? 2 : 1)
  const source = items[at]
  const m = source && /^([\w.\-/:]+)(?:#([\w-]+))?$/.exec(source)
  if (!m || (!m[2] && !/[-.:/\d]/.test(m[1]!))) return null
  const agent = items[at + 1]
  return { at, id: m[1]!, ...(m[2] && { effort: m[2] }), source: source!, ...(agent && /^[a-z][\w-]*$/i.test(agent) && { agent }) }
}

/** The line that closes a run, anywhere in a message: how long it took (1), and the share of the context in use (2), which
 *  Kimaki leaves out when the model tells no limit. Before the time stand at most the folder and the branch, and behind it
 *  the share or, without one, the model, which is one word: "-# *Tests ⋅ 5m ⋅ all green*" is an agent's own line. */
export const RUN_FOOTER = /^(?:-#|>) \*(?:[^*⋅\n]+ ⋅ ){0,2}(?=[<\d])(<1s|(?:\d+h ?)?(?:\d+m ?)?(?:\d+s)?) ⋅ (?:(\d+(?:\.\d+)?)%|[^\s*⋅]+)(?: ⋅ [^*⋅\n]+)*\*(?:\s*<@!?\d+>)?\s*$/m

const FOOTER = /^(?:-#|>) [*_]([^*\n]+)[*_](?:\s*<@!?\d+>)?\s*$/
const BETWEEN = /\s+[⋅·•]\s+/
/** A whole run footer line: "-# *main ⋅ 2m 30s ⋅ 31% ⋅ model#level ⋅ agent*", or its "> *…* <@owner>" form. */
export function footerModel(content: string): Seen | null {
  const m = FOOTER.exec(content.trim())
  if (!m) return null
  const found = footerItems(m[1]!.replace(/\\_/g, '_').split(BETWEEN))
  return found && { id: found.id, ...(found.effort && { effort: found.effort }), ...(found.agent && { agent: found.agent }) }
}

/** What the same line says of the run itself: how long it took, and the share of the context in use at its end. */
export function footerRun(content: string): { took: string; used?: number } | null {
  // The footer can be the last line of the message that ends the run.
  const m = RUN_FOOTER.exec(content.trim().split('\n').at(-1)!)
  return m && { took: m[1]!, ...(m[2] && { used: Number(m[2]) }) }
}

const COMPACTED = /^-# (?:context compacted(?: to \S+ tokens)?(?: \((\d+)%\))?|Compacting the session context)\s*$/gm
const ASKED = /^\*\*Context usage:\*\* (\d+)%, /m
/** How full an agent's context is, in percent, by the newest of its bot's lines that says it: the end of a run, a compaction
 *  (also in the middle of one), /context-usage. 'compacted': made smaller, and how full it is now the end of its next run says.
 *  Undefined where none of them says it. `contents`: oldest first. */
export function contextUsed(contents: readonly string[]): number | 'compacted' | undefined {
  for (let i = contents.length - 1; i >= 0; i--) {
    const text = contents[i]!, used = footerRun(text)?.used ?? ASKED.exec(text)?.[1]
    if (used !== undefined) return Number(used)
    const compacted = [...text.matchAll(COMPACTED)].at(-1)
    if (compacted) return compacted[1] === undefined ? 'compacted' : Number(compacted[1])
  }
}

/** A level of reasoning as a choice of his: in a menu, beside a model, on a button. In a line of the chat it stands as the bot writes it. */
export const levelName = (value: string | undefined) => (!value || value === 'none' || value === 'default' ? 'Default' : cap(value))

/** Kimaki follows a switch with "-# Switched model to Claude Opus 5.5 (high)". A name of the catalogue can end so too: "(latest)". */
export function switchedLine(text: string) {
  const m = /^-# Switched model to (.+?)(?: \((?!latest\)|reasoning\))([\w-]+)\))?$/i.exec(text.trim())
  return m ? { name: m[1]!, effort: m[2] } : null
}

// Kimaki edits the original retry or failure in place after a model pick.
// Plain retries and agent switches don't identify a new model.
function settledSwitch(text: string) {
  const m = /^(?:-# retrying <t:\d+:R>, (?:at )?<t:\d+:f> \(attempt \d+\): [^\n]+\n-# Switched to |-# ✗ [^\n]+\n-# Resumed on )([^\n]+?) by [^\n]+$/.exec(text.trim())
  return m ? { name: m[1]!, effort: undefined } : null
}

export const RECEIPT_SCOPES = {
  'Model set for this session:': 'session',
  'Model preference set for this channel:': 'channel',
  'Model preference set for all channels:': 'global',
} as const

/** A finished /model reply whose display and raw id agree; anything else (errors, wizard steps) is null. */
export function parseReceipt(text: string) {
  const lines = text.trim().split('\n')
  if (lines.length !== 4) return null
  const scope = RECEIPT_SCOPES[lines[0] as keyof typeof RECEIPT_SCOPES]
  const display = /^\*\*([^*]+)\*\* \/ \*\*([^*]+)\*\*(?: \(([\w-]+)\))?$/.exec(lines[1]!)
  const raw = /^`([^`]+)`$/.exec(lines[2]!)?.[1]
  if (!scope || !display || !raw || !raw.endsWith(`/${display[2]}${display[3] ? ` (${display[3]})` : ''}`) || !lines[3]) return null
  return { scope, provider: raw.slice(0, raw.indexOf('/')), id: display[2]!, effort: display[3], raw, note: lines[3], text: lines.join('\n') }
}

/** What a /model reply says it did, before the model and after it. */
export const RECEIPT_WORDS = {
  session: { lead: 'Switched to', tail: 'this session' },
  channel: { lead: 'New sessions use', tail: 'this channel' },
  global: { lead: 'New sessions use', tail: 'all channels' },
} as const

const named = (id: string, effort?: string) => `${modelName({ id })}${effort ? ` ${effort}` : ''}`
/** A message with the models in Kimaki's own lines by name, as the chat's chips have them: for every place that shows a
 *  message outside its chat (a thread's card, a reply, the Inbox, a pin, a notification). An id in a sentence stays. */
export function modelWords(content: string): string {
  if (!/[⋅·•]|\*using |^\s*Model /.test(content)) return content
  const receipt = parseReceipt(content)
  if (receipt) return `${RECEIPT_WORDS[receipt.scope].lead} ${named(receipt.id, receipt.effort)} · ${RECEIPT_WORDS[receipt.scope].tail}`
  return content.split('\n').map((line) => {
    const text = line.trim().replace(/\\_/g, '_'), using = USING.exec(text)
    if (using) return `-# *using ${named(using[2]!, using[3])}${using[4] ? ` ⋅ ${using[4]}` : ''}*`
    const items = FOOTER.exec(text)?.[1]!.split(BETWEEN), found = items && footerItems(items)
    if (!found) return line
    items[found.at] = named(found.id, found.effort)
    return text.replace(FOOTER, (all, was: string) => all.replace(was, () => items.join(' ⋅ ')))
  }).join('\n')
}

/** A line that names a thread's model: a run's start, a session /model receipt, a run footer. */
export function modelLine(content: string): Seen | null {
  const text = content.trim().replace(/\\_/g, '_')
  const using = USING.exec(text)
  if (using) return { provider: using[1]!, id: using[2]!, ...(using[3] && { effort: using[3] }), ...(using[4] && { agent: using[4] }) }
  const receipt = parseReceipt(text)
  if (receipt?.scope === 'session') return { provider: receipt.provider, id: receipt.id, ...(receipt.effort && { effort: receipt.effort }), next: true }
  return footerModel(text)
}

/** Whether a line says that a model was chosen, and not only what a run went on. */
export const choosesModel = (text: string) => Boolean(switchedLine(text) ?? settledSwitch(text)) || (modelLine(text) !== null && !footerModel(text))

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')
/** More of the agent's messages than this after a choice: a step has begun since, and runs on it. No line says so. */
const STEPPED = 1
const same = (ran: ThreadModel, chosen: { name: string; effort: string | undefined }) => {
  const names = [ran.id, `${ran.provider}/${ran.id}`, modelName(ran)].map(key)
  return names.includes(key(chosen.name)) && (!chosen.effort || !ran.effort || chosen.effort === ran.effort)
}

// `contents`: a thread's messages from its bots, oldest first. `known`: what an older look found.
export function threadModel(contents: string[], known?: ThreadModel | null): ThreadModel | null {
  let found: ThreadModel | null = null, ends = 0
  for (let i = contents.length - 1; i >= 0; i--) {
    const text = contents[i]!
    const chosen = switchedLine(text), switched = chosen ?? settledSwitch(text)
    if (switched) {
      // Chosen while a run was on its last step: that run's footer still names the model before, and the next one takes this.
      const late = chosen && found && ends === 1 && !same(found, chosen) && !footerRun(contents.slice(0, i).filter((line) => !parseReceipt(line)).at(-1) ?? '')
      if (found && !late) break
      // The receipt may be private. A public switch stands on its own, even
      // while the only other lines are the previous run and new tool steps.
      const { name, effort } = switched
      const raw = /^([\w.:-]+)\/([\w.:/-]+)$/.exec(name)
      if (raw) return pick({ provider: raw[1], id: raw[2]!, effort })
      const receipt = modelLine(contents[i - 1] ?? '')
      if (receipt?.next && key(receipt.id) === key(name)) return pick({ ...receipt, name, effort, ...(contents.length - 1 - i > STEPPED && { next: undefined }) })
      return pick({ id: name, name, effort })
    }
    const seen = modelLine(text)
    if (!seen) continue
    if (footerModel(text)) ends++
    else ends = 2
    if (!found) {
      found = pick({ ...seen, ...(contents.length - 1 - i > STEPPED && { next: undefined }) })
      continue
    }
    // Older lines fill in what the newest left out, for the same model.
    if (seen.id !== found.id) break
    found = { provider: seen.provider, agent: seen.agent, ...pick(found) } as ThreadModel
    found = pick(found)
  }
  if (!found) return known ?? null
  if (known && known.id === found.id && (!found.provider || !known.provider || found.provider === known.provider)) {
    found = pick({ provider: known.provider, agent: known.agent, name: known.name, ...found })
  }
  return found
}

// Only the fields that hold something: no key set to undefined.
const pick = (m: ThreadModel): ThreadModel => Object.fromEntries(Object.entries(m).filter(([, v]) => v !== undefined)) as ThreadModel
