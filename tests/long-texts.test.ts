// No paragraph explains how something works: a control and its state say it, a head names what stands under it. So a text of
// the app has 16 words at most, what a page takes from src/ too. A longer one gets in by its name below, under its reason;
// one that is gone or became shorter leaves the list. It is found by its first words.

import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { expect, test } from 'vitest'

const MOST = 16
const root = path.resolve(import.meta.dirname, '..')

const LONGER: Array<[why: string, texts: string[]]> = [
  ['no text to read: words of a language, of a stylesheet, or a page around another', [
    'web/src/Tooltip.tsx: .icon-button:not([data-tip-off]), .user-audio button, .panel-head button:is([title],',
    'web/src/highlight.tsx: const let var function return',
    'web/src/highlight.tsx: def class return if elif',
    'web/src/highlight.tsx: if then else elif fi',
    'web/src/highlight.tsx: fn let mut pub struct',
    'web/src/highlight.tsx: func package import var const',
    'web/src/kit-viewer.ts: .vk-viewer { position: fixed; inset:',
    'src/briefing.ts: <!doctype html> <html lang="en"> <head>',
  ]],
  ['the words Settings finds a page by, never shown', [
    'web/src/Settings.tsx: add a device current device',
    'web/src/Settings.tsx: hub setup health status doctor',
    'web/src/Settings.tsx: default themes colour themes same',
    'web/src/Settings.tsx: haptics vibration touch text readability',
    'web/src/Settings.tsx: send unsent messages when the',
    'web/src/Settings.tsx: voice calls mute microphone deafen',
    'web/src/Settings.tsx: how you use the app',
  ]],
  ['said to an agent, not to the person', [
    'web/src/FirstSteps.tsx: On the computer running my',
    'web/src/FirstSteps.tsx: Move my Discord history into',
    'web/src/Replicas.tsx: The hub\'s backup on …',
    'src/briefing.ts: … names a file ("path"):',
  ]],
  ['older than this rule; shorter words for each are known, and it leaves this list with them', [
    'web/src/AddComputer.tsx: Only for your own computers.',
    'web/src/AddComputer.tsx: From now on its agent',
    'web/src/AddComputer.tsx: This line holds the address',
    'web/src/AddServer.tsx: Give your new server a',
    'web/src/AddServer.tsx: Are you sure you want',
    'web/src/App.tsx: No code? Ask who invited',
    'web/src/App.tsx: Recording how you use the',
    'web/src/App.tsx: You\'re signed in, but no',
    'web/src/ConnectComputer.tsx: Your agent runs on this',
    'web/src/DiscordCopy.tsx: Follow the parent setting? If',
    'web/src/DiscordCopy.tsx: Copy conversations to Discord? From',
    'web/src/HubUnreachable.tsx: Vocorum needs its sign-in key',
    'web/src/HubUnreachable.tsx: Vocorum needs its sign-in key',
    'web/src/HubUnreachable.tsx: This happens when the hub',
    'web/src/HubUpdate.tsx: Its new version has been',
    'web/src/ManageThreads.tsx: Each gets it once. Where',
    'web/src/ManageThreads.tsx: Nobody wrote in them since.',
    'web/src/NativeLogin.tsx: That is your hub\'s address,',
    'web/src/NativeLogin.tsx: Someone may be in between.',
    'web/src/NativeLogin.tsx: Every detail by hand, for',
    'web/src/NativeLogin.tsx: On the hub’s computer, run',
    'web/src/NativeLogin.tsx: Use what you were sent.',
    'web/src/PairLinkNotice.tsx: That code is for …',
    'web/src/PairLinkNotice.tsx: This device is already added',
    'web/src/Panels.tsx: Dismiss every mention that does',
    'web/src/Settings.tsx: Taps, clicks, scrolls, screens and',
    'web/src/Settings.tsx: One line saying what this',
    'web/src/SettingsHealth.tsx: No machine is connected yet.',
    'web/src/SettingsHealth.tsx: Online: …. No machine is',
    'web/src/SettingsPeople.tsx: No other device can reach',
    'web/src/SettingsPeople.tsx: Replace all overrides on #…?',
    'web/src/SettingsPeople.tsx: Your phone and other computers',
    'web/src/SettingsPeople.tsx: On the new device, open',
    'web/src/SettingsPeople.tsx: On the new device, open',
    'web/src/TerminalPage.tsx: Your passkey opens each session.',
    'web/src/VoiceNotesHere.tsx: Sign in to an AI',
    'web/src/VoiceNotesHere.tsx: Those no AI plan listens',
    'web/src/WorkspacePage.tsx: Update the app to see',
    'web/src/WorkspaceSite.tsx: Ask the agent to start',
    'web/src/login.ts: This device\'s Tailscale account is',
    'web/src/login.ts: On this hub, this device’s',
    'web/src/native.ts: This app needs an update',
    'web/src/passes.tsx: What your friend’s agent reads',
    'web/src/passes.tsx: A model your agents can',
    'web/src/passes.tsx: One friend per pass, …',
    'web/src/preview-info.tsx: To make this preview your',
    'web/src/resume.ts: The model can’t take the',
    'web/src/resume.ts: The account is out of',
    'web/src/voice.ts: The talk could not start.',
    'web/src/writes.ts: The hub did not answer.',
    'web/src/dock/DockDialogs.tsx: On Windows and Linux, and',
    'web/src/dock/DockPage.tsx: The codes did not match.',
    'web/src/dock/DockPage.tsx: On Windows and Linux, any',
    'web/src/dock/DockPage.tsx: One of the devices was',
    'web/src/dock/DockPage.tsx: These chats are a copy',
    'web/src/dock/DockParts.tsx: On Windows and Linux, any',
    'web/src/friends/Ended.tsx: … Programs or keys put',
    'web/src/friends/FullAccess.tsx: Whoever gives orders to your',
    'src/opencode-old.ts: OpenCode … is running on',
  ]],
]

/** The app's own files, and those of src/ that they take something from. */
function sources() {
  const files = fs.readdirSync(path.join(root, 'web/src'), { recursive: true }).map(String).filter((f) => /\.tsx?$/.test(f)).map((f) => `web/src/${f}`)
  const seen = new Set(files)
  for (const file of files) {
    for (const [line, from] of fs.readFileSync(path.join(root, file), 'utf8').matchAll(/^(?:import|export) .*from '(\.[^']+\.tsx?)'/gm)) {
      const to = path.relative(root, path.resolve(root, path.dirname(file), from!))
      if (line.startsWith('import type') || seen.has(to) || !to.startsWith('src/')) continue
      seen.add(to)
      files.push(to)
    }
  }
  return files
}

const INLINE = /^(b|i|em|strong|span|a|code|small|kbd)$/
/** What is read as one text: words in bold in the middle of a sentence are part of it, another control ends it. */
function said(n: ts.Node): string {
  if (ts.isJsxText(n)) return n.text
  if (ts.isJsxExpression(n)) return !n.expression ? '' : ts.isStringLiteralLike(n.expression) ? n.expression.text : ' … '
  if (ts.isJsxElement(n) && INLINE.test(n.openingElement.tagName.getText())) return n.children.map(said).join('')
  return '\0'
}

function longTexts(file: string, source: string): string[] {
  const found: string[] = []
  const add = (raw: string) => {
    const text = raw.replace(/\s+/g, ' ').trim()
    // The path of an icon has letters, and no two words side by side.
    if (/[a-z]{2} [a-z]/i.test(text) && text.split(' ').filter((w) => /[a-z]/i.test(w)).length > MOST) found.push(text)
  }
  const visit = (n: ts.Node) => {
    if ((ts.isJsxElement(n) || ts.isJsxFragment(n)) && n.children.some((c) => ts.isJsxText(c) && c.text.trim())) n.children.map(said).join('').split('\0').forEach(add)
    else if (ts.isStringLiteralLike(n)) add(n.text)
    else if (ts.isTemplateExpression(n)) add(n.head.text + n.templateSpans.map((s) => `…${s.literal.text}`).join(''))
    ts.forEachChild(n, visit)
  }
  visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS))
  return found
}

test('a text is found whole, however it is written', () => {
  const words = (n: number) => Array.from({ length: n }, () => 'word').join(' ')
  const of = (source: string) => longTexts('x.tsx', source).length
  expect(of(`<p>${words(16)}</p>`)).toBe(0)
  expect(of(`<p>${words(17)}</p>`)).toBe(1)
  expect(of(`<p>${words(9)} <b>${words(8)}</b></p>`)).toBe(1)
  expect(of(`<p>${words(9)}<button>${words(9)}</button></p>`)).toBe(0)
  expect(of(`<Row note="${words(17)}" />`)).toBe(1)
  expect(of(`const NOTE = \`${words(9)} \${n} ${words(8)}\``)).toBe(1)
})

test('no text of the app is longer than 16 words, but for those named here with a reason', () => {
  const named = LONGER.flatMap(([, texts]) => texts), used = new Set<string>()
  const long = sources().flatMap((file) => longTexts(file, fs.readFileSync(path.join(root, file), 'utf8')).map((text) => `${file}: ${text}`))
  const others = long.filter((text) => { const name = named.find((n) => text.startsWith(n)); if (name) used.add(name); return !name })
  expect(others, 'say it in 16 words, or let the control say it').toEqual([])
  expect(named.filter((n) => !used.has(n)), 'gone or short now: take it off the list').toEqual([])
})
