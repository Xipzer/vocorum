import { describe, expect, test } from 'vitest'
import { deriveState, machineName, type LiteMessage } from '../src/sessions.ts'

const OWNER = '100'
const BOT = '200'
let id = 1000
const at = (minutesAgo: number) => new Date(Date.UTC(2026, 10, 24, 12, 0) - minutesAgo * 60_000).toISOString()
const NOW = Date.UTC(2026, 10, 24, 12, 0)
const owner = (content: string, ago = 10): LiteMessage => ({ id: String(id++), authorId: OWNER, bot: false, type: 0, content, components: [], attachments: [], timestamp: at(ago) })
const bot = (content: string, extra: Partial<LiteMessage> = {}, ago = 5): LiteMessage => ({ id: String(id++), authorId: BOT, bot: true, type: 0, content, components: [], attachments: [], timestamp: at(ago), ...extra })
const buttons = (...labels: string[]) => [{ type: 1, components: labels.map((label, i) => ({ type: 2, style: i === 0 ? 3 : 2, label, custom_id: `b${i}` })) }]
const FOOTER = '-# *project ⋅ main ⋅ 2m 30s ⋅ 31% ⋅ model*'

describe('deriveState', () => {
  test('buttons sent on their own ask what the agent said to him just before or after, not what it said earlier', () => {
    const named = bot(`<@${OWNER}> which trees first?`), pressed = bot('', { components: buttons('Pears', 'Plums') })
    const ask = (...said: LiteMessage[]) => deriveState([owner('go', 10), ...said], OWNER, { now: NOW }).ask
    expect(ask(named, pressed)).toMatchObject({ text: 'which trees first?', messageId: pressed.id, saidIn: named.id, choices: [{ label: 'Pears' }, { label: 'Plums' }] })
    expect(ask(named, bot(FOOTER), pressed)).toMatchObject({ saidIn: named.id })
    expect(ask(named, bot('The pears are done.'), pressed)).toMatchObject({ text: '', messageId: pressed.id })
    expect(ask(named, bot('The pears are done.'), pressed)).not.toHaveProperty('saidIn')
    expect(ask(bot('', { components: buttons('Pears') }), named)).toMatchObject({ text: 'which trees first?', messageId: named.id })
  })

  test('a failed run with Resume stays failed: its controls ask nothing; once pressed and removed the turn reads as before', () => {
    const resume = (custom_id: string) => [{ type: 1, components: [{ type: 2, style: 1, label: 'Resume', custom_id }] }]
    const failure = bot('✗ ECONNREFUSED 127.0.0.1:443', { components: resume('run-resume:1:network') }, 2)
    const state = deriveState([owner('do it', 10), failure], OWNER, { now: NOW })
    expect(state).toMatchObject({ state: 'failed', error: 'The connection failed.' })
    // A model menu of the same kind, too.
    const menu = bot('✗ blocked by the provider', { components: [{ type: 1, components: [{ type: 3, custom_id: 'run-resume:2:blocked', options: [] }] }] }, 2)
    expect(deriveState([owner('do it', 10), menu], OWNER, { now: NOW }).state).toBe('failed')
    // Any other button still asks.
    const other = bot('Pick one', { components: buttons('Yes', 'No') }, 2)
    expect(deriveState([owner('do it', 10), other], OWNER, { now: NOW }).state).toBe('waiting')
    // Disabled after the press: nothing to resume, nothing asked.
    const spent = bot('✗ ECONNREFUSED', { components: [{ type: 1, components: [{ type: 2, style: 1, label: 'Resume', custom_id: 'run-resume:1:network', disabled: true }] }] }, 2)
    expect(deriveState([owner('do it', 10), spent], OWNER, { now: NOW }).state).not.toBe('waiting')
    // A run that will be tried again by itself is failed and says so; any other cause does not.
    const waiting = bot('Rate limited: trying again at 21:40', { components: resume('run-resume:1:wait') }, 2)
    expect(deriveState([owner('do it', 10), waiting], OWNER, { now: NOW })).toMatchObject({ state: 'failed', retrying: true })
    expect(deriveState([owner('do it', 10), failure], OWNER, { now: NOW })).not.toHaveProperty('retrying')
  })

  test('a message sent to fork never makes this thread busy; one that waits only once its bot delivered it', () => {
    const done = bot(`Done. ${FOOTER}`, {}, 12)
    const sent = (delivery: string, outcome?: string) => ({ ...owner('do this next', 2), delivery, ...(outcome && { outcome }) })
    expect(deriveState([done, owner('do this', 2)], OWNER, { now: NOW }).state).toBe('busy')
    expect(deriveState([done, sent('fork')], OWNER, { now: NOW }).state).not.toBe('busy')
    expect(deriveState([done, sent('fork', 'delivered')], OWNER, { now: NOW }).state).not.toBe('busy')
    const ask = bot(`<@${OWNER}> **Question:** which branch?`, {}, 3)
    for (const way of ['queue', 'add']) {
      expect(deriveState([done, sent(way)], OWNER, { now: NOW }).state).not.toBe('busy')
      expect(deriveState([done, sent(way, 'removed')], OWNER, { now: NOW }).state).not.toBe('busy')
      expect(deriveState([done, sent(way, 'delivered')], OWNER, { now: NOW }).state).toBe('busy')
      // Sent while the agent asks something: the question still stands.
      expect(deriveState([owner('start', 20), ask, sent(way)], OWNER, { now: NOW }).state).toBe('waiting')
    }
  })

  test('a button the app presses itself offers something and asks nothing', () => {
    const under = (custom_id: string) => bot('Signed in.', { components: [{ type: 1, components: [{ type: 2, style: 3, label: 'Sign in on all computers', custom_id }] }] }, 2)
    expect(deriveState([owner('/login', 10), under('vocorum:sign-in-all:claude:sam@example.com')], OWNER, { now: NOW }).state).not.toBe('waiting')
    expect(deriveState([owner('/login', 10), under('another')], OWNER, { now: NOW }).state).toBe('waiting')
  })

  test('an alert card that mentions the owner, with nothing to answer, is a notice, not waiting', () => {
    const card = (extra: any[] = []) => [{ type: 17, accent_color: 0xe5484d, components: [{ type: 10, content: `<@${OWNER}> The service has been unreachable since 20:56Z.` }, ...extra] }]
    expect(deriveState([bot('', { components: card(), flags: 32768 } as Partial<LiteMessage>)], OWNER, { now: NOW }).state).not.toBe('waiting')
    // With a live button, or a mention in the text itself, it still asks.
    expect(deriveState([bot('', { components: card(buttons('Retry')) } as Partial<LiteMessage>)], OWNER, { now: NOW }).state).toBe('waiting')
    expect(deriveState([bot(`<@${OWNER}> can you check?`, { components: card() } as Partial<LiteMessage>)], OWNER, { now: NOW }).state).toBe('waiting')
    // A plain card (no accent) with a mention still asks.
    expect(deriveState([bot('', { components: [{ type: 17, components: [{ type: 10, content: `<@${OWNER}> which one?` }] }] })], OWNER, { now: NOW }).state).toBe('waiting')
    // In a box sent as a spoiler it asks all the same; the line that says so shows none of its words.
    expect(deriveState([bot('', { components: [{ type: 17, spoiler: true, components: [{ type: 10, content: `<@${OWNER}> is it hunter2?` }] }] })], OWNER, { now: NOW })).toMatchObject({ state: 'waiting', ask: { text: 'Spoiler' } })
  })

  test('a turn that ends with a footer is done', () => {
    expect(deriveState([owner('fix it'), bot('-# ┣ read *a.ts*'), bot(`Fixed.\n${FOOTER}`)], OWNER, { now: NOW }).state).toBe('done')
    // Of a model that tells no limit it says no share.
    expect(deriveState([owner('fix it'), bot('Fixed.'), bot('-# *master ⋅ <1s ⋅ one*')], OWNER, { now: NOW }).state).toBe('done')
    expect(deriveState([owner('fix it'), bot('-# *Tests ⋅ 5m ⋅ all green*')], OWNER, { now: NOW }).state).toBe('idle')
  })

  test('live buttons wait for the owner and carry their choices', () => {
    const result = deriveState([owner('fix it'), bot('Commit changes?', { components: buttons('Commit', 'Other') })], OWNER, { now: NOW })
    expect(result.state).toBe('waiting')
    expect(result.ask?.text).toBe('Commit changes?')
    expect(result.ask?.choices?.map((c) => c.label)).toEqual(['Commit', 'Other'])
  })

  test('a question too long to be read whole is answered where it can be read, not from the list', () => {
    const long = deriveState([owner('fix it'), bot('Commit changes? ' + 'details '.repeat(3000), { components: buttons('Commit', 'Other') })], OWNER, { now: NOW })
    expect(long.state).toBe('waiting')
    expect(long.ask?.text.startsWith('Commit changes? details')).toBe(true)
    expect(long.ask?.openOnly).toBe(true)
    expect(long.ask?.choices).toBeUndefined()
  })

  test('a question followed by a footer still waits', () => {
    expect(deriveState([owner('go'), bot('**Question:** which one?', { components: [{ type: 1, components: [{ type: 3, custom_id: 's', options: [] }] }] }), bot(FOOTER)], OWNER, { now: NOW }).state).toBe('waiting')
  })

  test('the owner answering clears an older question', () => {
    const result = deriveState([owner('go', 20), bot('Commit?', { components: buttons('Commit') }, 15), owner('yes, commit', 3)], OWNER, { now: NOW })
    expect(result.state).toBe('busy')
  })

  test('his press answers the question it was, also where it was asked before; another one still waits', () => {
    const you = `<@${OWNER}>`, pressed = (label: string, minutes = 1) => bot(`-# clicked "${label}"`, {}, minutes)
    const state = (...turn: LiteMessage[]) => deriveState([owner('go', 60), ...turn], OWNER, { now: NOW })
    // Asked twice, answered once: Kimaki closes every copy.
    expect(state(bot('Go on?', {}, 22), pressed('Yes', 20), bot('Go on?', {}, 15), pressed('Yes')).state).not.toBe('waiting')
    // One it left open is another question, whatever its button is called.
    expect(state(bot('Go on?', {}, 22), bot('', { components: buttons('Yes') }, 20), bot('Go on?', {}, 15), pressed('Yes')).state).toBe('waiting')
    // The words that named him above the buttons went with them.
    expect(state(bot(`${you} may I restart it?`, {}, 20), pressed('Restart')).state).not.toBe('waiting')
    // A different question from before, and one asked since, are still open.
    expect(state(bot('Which colour?', { components: buttons('Blue', 'Green') }, 20), pressed('Restart'))).toMatchObject({ state: 'waiting', ask: { text: 'Which colour?' } })
    expect(state(pressed('Restart', 9), bot('Again?', { components: buttons('Restart', 'Not now') }, 2))).toMatchObject({ state: 'waiting', ask: { text: 'Again?' } })
    // Only what a press leaves is one: not the agent's words about it.
    expect(state(bot('Go on?', { components: buttons('Yes') }, 20), bot('You clicked "Yes" yesterday.', {}, 2)).state).toBe('waiting')
  })

  test('a question its agent took back waits for him no more; another one still does', () => {
    const you = `<@${OWNER}>`, state = (...turn: LiteMessage[]) => deriveState([owner('go', 60), ...turn], OWNER, { now: NOW })
    // The second is what stands there once he has pressed it all the same.
    for (const line of ['no longer needed', 'no longer needed: the agent took this question back']) {
      expect(state(bot(`${you} may I restart it?`, {}, 20), bot(`-# ${line}`, {}, 1)).state, line).not.toBe('waiting')
      expect(state(bot('Which colour?', { components: buttons('Blue') }, 20), bot(`-# ${line}`, {}, 1)).state, line).toBe('waiting')
    }
    expect(state(bot(`${you} may I restart it?`, {}, 20), bot('The old one is no longer needed.', {}, 2)).state).toBe('waiting')
  })

  test('a press on a common word answers its own question only', () => {
    const you = `<@${OWNER}>`, state = (...turn: LiteMessage[]) => deriveState([owner('go', 60), ...turn], OWNER, { now: NOW })
    for (const names of [['Yes'], ['Yes', 'No']]) {
      const waits = state(bot('Delete the old build?', {}, 22), bot('', { components: buttons(...names) }, 20), bot('Land it?', {}, 15), bot('-# clicked "Yes"', {}, 1))
      expect(waits).toMatchObject({ state: 'waiting', ask: { before: 'Delete the old build?' } })
    }
    // Named in the words above both, and still a common word.
    expect(state(bot('**No** keeps the old build. Delete it?', {}, 22), bot('', { components: buttons('Yes', 'No') }, 20), bot('Nothing is lost. Land it?', {}, 15), bot('-# clicked "No"', {}, 1))).toMatchObject({ state: 'waiting' })
    // Words alone: those the buttons came under, with what he was told between; not a question before them.
    expect(state(bot(`${you} may I restart it?`, {}, 20), bot('It takes a minute.', {}, 10), bot('-# clicked "Restart"', {}, 1)).state).not.toBe('waiting')
    expect(state(bot(`${you} which colour?`, {}, 20), bot('Land it?', {}, 10), bot('-# clicked "Yes"', {}, 1)).state).toBe('waiting')
    // What a press left behind is not what the next buttons stand under.
    expect(state(bot('Two things. Land it?', {}, 20), bot('-# clicked "Yes"', {}, 9), bot('', { components: buttons('Blue') }, 5)).ask).toMatchObject({ before: 'Two things. Land it?' })
  })

  test('a sudo question is answered where it can be read, also when its buttons come alone', () => {
    const ask = (words: string) => deriveState([owner('go'), bot(words), bot('', { components: buttons('Yes', 'Not now') })], OWNER, { now: NOW }).ask
    for (const words of ['May I run sudo apt upgrade?', 'This needs sudo once.\n\nMay I go on?', 'May I run this?\n```\nsudo apt upgrade\n```', `<@${OWNER}> may I run sudo apt upgrade?`]) {
      expect(ask(words)).toMatchObject({ openOnly: true })
      expect(ask(words)).not.toHaveProperty('choices')
    }
    expect(ask('May I restart it?')).toMatchObject({ choices: [{ label: 'Yes' }, { label: 'Not now' }] })
    // The command as a message of its own; a step the agent has already done is not what it asks.
    const under = (words: string, between: string) => deriveState([owner('go'), bot(words), bot(between), bot('', { components: buttons('Yes', 'Not now') })], OWNER, { now: NOW }).ask
    expect(ask('```\nsudo apt upgrade\n```')).toMatchObject({ openOnly: true })
    for (const words of ['May I run this?', `<@${OWNER}> may I run this?`]) {
      expect(under(words, '```\nsudo apt upgrade\n```')).toMatchObject({ openOnly: true })
      expect(under(words, '-# ┣ shell _sudo -n true_')).toHaveProperty('choices')
    }
  })

  test('buttons sent under a message that asks nothing carry the last of what it said', () => {
    const ask = (words: string) => deriveState([owner('go'), bot(words), bot('', { components: buttons('Known, let it in', 'Post it here') })], OWNER, { now: NOW }).ask
    expect(ask('A login came from the new office.\n\n**Known** lets it in. Where should the link go?\n\nBoth are ready.')).toMatchObject({ text: '', before: 'Known lets it in. Where should the link go?' })
    expect(ask('One login is new.\n\nBoth are ready.')).toMatchObject({ text: '', before: 'Both are ready.' })
    expect(ask('No hurry. Look at it first, then press **Known, let it in**.\n\nWhy now? It is new.\n\nI look again at nine.')).toMatchObject({ text: '', before: 'No hurry. Look at it first, then press Known, let it in.' })
    expect(ask('-# ┣ read *a.ts*')).not.toHaveProperty('before')
    // Hidden words stay hidden, also where they run over more than one paragraph: this goes to a lock screen.
    for (const words of ['The code is ||first\n\nsecond|| now.', 'It is ||first\n\nsecond\n\nKnown, let it in?|| so.', '||first\n\nsecond||']) expect(ask(words)?.before ?? '').not.toMatch(/first|second|Known/)
  })

  test('buttons sent alone under a callout are about what it says; one that only adds a note leaves the question above it', () => {
    const box = (content: string, ...more: unknown[]) => bot('', { components: [{ type: 17, accent_color: 0x00d2ff, components: [{ type: 10, content }, ...more] }] as LiteMessage['components'] })
    const ask = (...turn: LiteMessage[]) => deriveState([owner('go'), ...turn, bot('', { components: buttons('Let it in', 'Not now') })], OWNER, { now: NOW }).ask
    expect(ask(bot('I looked at both logins.'), box('**Decide:** shall the new office come in?'))).toMatchObject({ text: '', before: 'Decide: shall the new office come in?' })
    expect(ask(bot('What do you say?'), box('**Let it in** opens the door for a day.'))).toMatchObject({ before: 'Let it in opens the door for a day.' })
    expect(ask(box('One login is new.'))).toMatchObject({ before: 'One login is new.' })
    expect(ask(bot('Shall the new office come in?'), box('It takes a minute.'))).toMatchObject({ before: 'Shall the new office come in?' })
    // Pressed already: a question of its own, not what these are about.
    expect(ask(bot('Two logins are new.'), box('Which colour?', { type: 1, components: [{ type: 2, style: 1, label: 'Blue', custom_id: 'blue', disabled: true }] }))).toMatchObject({ before: 'Two logins are new.' })
    // About sudo it is answered where all of it can be read, whichever of the two says so.
    for (const turn of [[bot('May I run this?'), box('`sudo apt upgrade`')], [bot('May I run sudo apt upgrade?'), box('It takes a minute.')]]) expect(ask(...turn)).toMatchObject({ openOnly: true })
  })

  test('buttons sent alone say what is asked first, then what they do', () => {
    const ask = (words: string) => deriveState([owner('go'), bot(words), bot('', { components: buttons('Add it', 'Leave it out') })], OWNER, { now: NOW }).ask!.before
    const does = 'What the buttons do: Add it: it goes into 0.2.7 if the checks pass. Leave it out: nothing changes.'
    expect(ask(`It is built. One decision for you: do you want the lamp in the hall?\n\n${does}`)).toBe(`One decision for you: do you want the lamp in the hall? ${does}`)
    // The last question counts, also after what the buttons do.
    expect(ask(`Is it bright enough? It is.\n\n${does}\n\nMay it go in "today?"`)).toBe(`May it go in "today?" ${does}`)
    // One that has both stays as it was written, unless its question would be cut off.
    expect(ask('Add it puts the lamp in the hall. May I do that now?')).toBe('Add it puts the lamp in the hall. May I do that now?')
    const long = 'Add it puts the lamp in the hall, over the door where the old one was, with the same switch and a new cable that is already in the wall and tested twice by now.'
    expect(ask(`${long} May I do that now?`)).toMatch(/^May I do that now\? Add it puts the lamp in the hall, .+…$/)
    // The same where the agent calls him by name, with buttons or without, and nothing changes in a short one.
    const named = (words: string, ...more: LiteMessage[]) => deriveState([owner('go'), bot(`<@${OWNER}> ${words}`), ...more], OWNER, { now: NOW }).ask!.text
    const report = 'The lamp is built and tested in both rooms, and the old one is in its box again, with the cable and the two screws that were left over from the first try.'
    expect(named(`${report}\n\nShall the lamp go in?\n\n${does}`, bot('', { components: buttons('Add it', 'Leave it out') }))).toBe(`Shall the lamp go in? ${does}`)
    expect(named(`${report}\n\nShall the lamp go in?`)).toBe('Shall the lamp go in?')
    expect(named('The lamp is built. Shall it go in?\n\nNo hurry.')).toBe('The lamp is built. Shall it go in? No hurry.')
    expect(named(`${report}\n\nLook at it tonight.`)).toMatch(/^The lamp is built and tested/)
    // A question that only leads on is none, and without one it is as it was.
    for (const lead of ['Why? It was dark.', 'Why now? It was dark.', 'It was dark.']) expect(ask(`${lead}\n\n${does}`)).toBe(does)
  })

  test('a question taken out of a message shows no password whose name stands in the paragraph before, and no code', () => {
    const report = 'The lamp is built and tested in both rooms, and the old one is in its box again, with the cable and the two screws that were left over from the first try.'
    const said = (words: string) => {
      const sent = bot('', { components: buttons('Keep', 'New') })
      const named = deriveState([owner('go'), bot(`<@${OWNER}> ${words}`), sent], OWNER, { now: NOW }).ask!, alone = deriveState([owner('go'), bot(words), sent], OWNER, { now: NOW }).ask!
      return [named.text, alone.before]
    }
    for (const words of said(`${report}\n\nAPI_KEY=\n\ntulipGarden77x Keep, or shall I make a new one?`)) expect(words).toBe('•••••• Keep, or shall I make a new one?')
    for (const words of said(`${report} Shall I go on with it?\n\n\`\`\`sql\nselect 1\n\nselect * from t where a = ? and Keep it for now?\n\nend\n\`\`\`\n\nNo hurry.`)) expect(words).toMatch(/^Shall I go on with it\? The lamp is built/)
  })

  test('disabled buttons do not wait', () => {
    const disabled = [{ type: 1, components: [{ type: 2, style: 3, label: 'Commit', custom_id: 'c', disabled: true }] }]
    expect(deriveState([owner('go'), bot(`Done\n${FOOTER}`, { components: disabled })], OWNER, { now: NOW }).state).toBe('done')
  })

  test('a mention of the owner waits; risky or draft choices are open-only', () => {
    expect(deriveState([owner('go'), bot(`<@${OWNER}> please check`)], OWNER, { now: NOW }).state).toBe('waiting')
    const risky = deriveState([owner('go'), bot('Send it?', { components: buttons('Send', 'Edit first') })], OWNER, { now: NOW })
    expect(risky.ask?.choices).toBeUndefined()
    expect(risky.ask?.openOnly).toBe(true)
    // Sent alone, their labels are the question; buttons the lists do offer are not said twice.
    expect(deriveState([owner('go'), bot('', { components: buttons('Delete everything', 'Keep') })], OWNER, { now: NOW }).ask).toMatchObject({ text: 'Delete everything or Keep', openOnly: true })
    expect(deriveState([owner('go'), bot('', { components: buttons('Restart', 'Not now') })], OWNER, { now: NOW }).ask).toMatchObject({ text: '', choices: [{ label: 'Restart' }, { label: 'Not now' }] })
    expect(deriveState([owner('go'), bot('', { components: buttons(`Delete ${'everything '.repeat(30)}`, 'Keep') })], OWNER, { now: NOW }).ask!.text.length).toBeLessThanOrEqual(161)
    const draft = deriveState([owner('go'), bot('Draft below', { attachments: [{ filename: 'reply.md' }] }), bot('Happy with it?', { components: buttons('Yes', 'No') })], OWNER, { now: NOW })
    expect(draft.ask?.openOnly).toBe(true)
  })

  test('only the agent asks, in its own words: never what somebody sent it, a quote, a small line or code', () => {
    const state = (content: string, extra: Partial<LiteMessage> = {}) => deriveState([owner('go'), bot(content, extra)], OWNER, { now: NOW }).state
    const you = `<@${OWNER}>`
    // Prompts of other agents and of routines, as Kimaki shows them: every line small, a code block as it was.
    for (const shown of [
      `-# » **CLI:** for your check before anything is wired.\n-# - **Question:** is the session check enough for the switch?`,
      `-# » Merged 2 queued messages\n-# **CLI** 21:55: 2 queued messages, merged into one. Answer each of them:\n-# --- 1 of 2: CLI (agent from thread "Docs") at 21:55 UTC ---\n-# **Question:** may that be the shared record?\n-# --- 2 of 2 ---\n-# Tell ${you} in your answer.`,
      `-# » routine #48: read the pages. If one is genuinely live, say so and mention ${you}.`,
      `-# » **CLI:** the log says\n\`\`\`\n**Question:** which branch?\n${you} please check\n\`\`\`\n-# Fix it.`,
      '-# Permission to go on? **Question:** no',
    ]) expect(state(shown), shown).not.toBe('waiting')
    // The agent's own words about a question are not one, nor is a quote, an example or a card about permissions.
    expect(state('The mark comes on when a message holds the words "**Question:**".')).not.toBe('waiting')
    expect(state(`You wrote:\n> **Question:** which branch?\n> ${you}\nMain, as before.`)).not.toBe('waiting')
    expect(state(`He was asked:\n>>> ${you} first line\n**Question:** which branch?`)).not.toBe('waiting')
    expect(state(`An agent names him with \`${you}\` and asks with \`**Question:**\`.`)).not.toBe('waiting')
    expect(state('', { components: [{ type: 17, accent_color: 0xf59e0b, components: [{ type: 10, content: '**Permissions** of the channel are unchanged.' }] }] })).not.toBe('waiting')
    // What does ask: open buttons, a question put as one, his name in the agent's own words, also beside all of the above.
    expect(state('-# Choose below', { components: buttons('Yes', 'No') })).toBe('waiting')
    expect(state('Two ways to go.\n**Question:** which branch?')).toBe('waiting')
    expect(state(`> which branch?\n${you} your call.\n\`\`\`\ngit switch\n\`\`\``)).toBe('waiting')
    expect(state(`\`\`\`\nmain\n\`\`\`\nDone, <@!${OWNER}>, please look.`)).toBe('waiting')
    // Relayed work after an open question leaves it open.
    expect(deriveState([owner('go', 60), bot(`${you} may I delete it?`, {}, 50), bot('-# » **CLI:** the build is green', {}, 5), bot(`Noted.\n${FOOTER}`, {}, 4)], OWNER, { now: NOW })).toMatchObject({ state: 'waiting', ask: { text: 'may I delete it?' } })
  })

  test('a permission request waits, and sudo is open-only', () => {
    const permission = [{ type: 17, accent_color: 0x8b5cf6, components: [{ type: 10, content: '**Permission required**\n`sudo systemctl restart x`' }, ...buttons('Accept', 'Reject')] }]
    const result = deriveState([owner('go'), bot('', { components: permission })], OWNER, { now: NOW })
    expect(result.state).toBe('waiting')
    expect(result.ask?.openOnly).toBe(true)
  })

  test('a permission request is asked in the words of its card, and only the button that allows for good is renamed', () => {
    const row = (...ids: Array<[string, string]>) => [{ type: 1, components: ids.map(([custom_id, label]) => ({ type: 2, style: 3, custom_id, label })) }]
    const say = (command: string) => deriveState([owner('go'), bot(`**Permission required**\n**Type:** \`bash\`\n**Pattern:** \`${command}\``, { components: row(['permission_once:1', 'Accept'], ['permission_always:1', 'Accept Always'], ['other', 'Accept Always']) })], OWNER, { now: NOW }).ask
    expect(say('ls pier')).toMatchObject({ text: 'Run this command? ls pier' })
    expect(say('ls pier')?.choices?.map((c) => [c.label, c.style])).toEqual([['Accept', 3], ['Always allow', 2], ['Accept Always', 3]])
    // What is offered here is judged by the message as it was written.
    expect(say('sudo ls pier')?.openOnly).toBe(true)
  })

  test('a red callout fails', () => {
    const red = [{ type: 17, accent_color: 0xef4444, components: [{ type: 10, content: '`vllm serve` crashed' }] }]
    const result = deriveState([owner('go'), bot('', { components: red })], OWNER, { now: NOW })
    expect(result.state).toBe('failed')
    expect(result.error).toBe('vllm serve crashed')
  })

  test('tool lines without a footer are busy, with the last step', () => {
    const result = deriveState([owner('go'), bot('-# ┣ read *a.ts*\n-# ┣ shell _pnpm test_')], OWNER, { now: NOW })
    expect(result.state).toBe('busy')
    expect(result.lastStep).toBe('shell pnpm test')
  })

  test('typing is busy; a fresh prompt with no reply is busy; an old done turn is idle', () => {
    expect(deriveState([owner('go'), bot(`ok\n${FOOTER}`)], OWNER, { now: NOW, typingUntil: NOW + 5000 }).state).toBe('busy')
    expect(deriveState([owner('go', 2)], OWNER, { now: NOW }).state).toBe('busy')
    expect(deriveState([owner('go', 60 * 24 * 9), bot(`ok\n${FOOTER}`, {}, 60 * 24 * 8)], OWNER, { now: NOW }).state).toBe('idle')
  })
})

test('a footer that pings the owner is done, not waiting; week-old asks and hour-old runs are idle', () => {
  const ping = `> *project ⋅ 12s ⋅ 4% ⋅ model* <@${OWNER}>`
  expect(deriveState([owner('go'), bot('Answer'), bot(ping)], OWNER, { now: NOW }).state).toBe('done')
  expect(deriveState([owner('go', 60 * 24 * 9), bot('Commit?', { components: buttons('Commit') }, 60 * 24 * 8)], OWNER, { now: NOW }).state).toBe('idle')
  expect(deriveState([owner('go', 120), bot('-# ┣ read *a.ts*', {}, 90)], OWNER, { now: NOW }).state).toBe('idle')
})

test('machineName: registered bots and Kimaki categories are machines, others are not', () => {
  expect(machineName('desktop', ['desktop'])).toBe('desktop')
  expect(machineName('Kimaki Homelab')).toBe('Homelab')
  expect(machineName('Text Channels')).toBeNull()
  // A mirrored Discord category is named after the machine's Discord bot.
  expect(machineName('Kimaki Desk PC', ['desk-pc'], { 'desk pc': 'desk-pc' })).toBe('desk-pc')
  expect(machineName('Desk PC', ['desk-pc'], { 'desk pc': 'desk-pc' })).toBe('desk-pc')
  expect(machineName('Kimaki Laptop', ['desk-pc'], { 'desk pc': 'desk-pc' })).toBe('Laptop')
  // Kimaki writes the computer's own name, the hub keeps it in letters, digits and dashes.
  expect(machineName('Kimaki Web-1.example.com', ['web-1', 'web-1-example-com'])).toBe('web-1-example-com')
  expect(machineName('Kimaki DESK_7', ['desk-7'])).toBe('desk-7')
  expect(machineName('Kimaki Desk 7', ['desk-7', 'attic'], { 'desk 7': 'attic' })).toBe('attic')
  expect(machineName('Desk 7', ['desk-7'])).toBeNull()
})
