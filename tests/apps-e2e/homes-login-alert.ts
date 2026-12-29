// A press on the alert about a login that has ended opens Usage, on the iPhone (homes.ts --login-alert; place.rs, login-news.ts).
// The hub is the real one, the computer a stand-in, and the press is a finger's (ios-hand).
import assert from 'node:assert/strict'
import type { Kit } from './homes.ts'
import { computers, login } from './homes-sign-in-all.ts'

type More = { hand: { ready: () => Promise<unknown>; does: (what: 'alert' | 'banner' | 'allow', words: string) => unknown; saw: () => string; done: () => unknown }; sh: (script: string) => string; picture: (name: string) => Promise<unknown> }
export async function loginAlert({ A, work, on, until, sleep, check, hand, sh, picture }: Kit & More) {
  const { report, end } = await computers(A, [])
  const app = () => A.hub.events.connections().filter((c) => c.kind === 'app')
  const inChat = async () => {
    await on('own', `(location.hash = '#/c/${work}', 1)`)
    await until('the chat before him', () => app().some((c) => c.visible && c.channelId === work))
    await sleep(3000)
  }
  // Each login is told of once.
  const ends = (who: string) => report('desk', [login(who, { active: true, status: 'login' })])
  // His login on Usage, whatever its row is there (a phone has another than a computer).
  const usage = async (who: string) => {
    return until('Usage', async () => (await on<string>('own', `location.hash === '#/x/usage' && document.visibilityState === 'visible' ? ([...document.querySelectorAll('li, [role=listitem], button')].find((el) => el.getClientRects().length && el.innerText.includes('${who}@example.com'))?.innerText ?? '').replace(/\\s+/g, ' ').slice(0, 120) : ''`)) || null, 60)
  }
  const looked = (name: string, does: () => Promise<unknown>) => check(name, async () => {
    try { return await does() } catch (e) { await picture('fail'); throw new Error(`${(e as Error).message.slice(0, 500)} ${heard()}`) }
  })
  /** What the app itself says of a press, and what the hand found. */
  const heard = () => `the app heard ${sh(`xcrun simctl spawn "$udid" log show --last 2m --style compact --predicate 'process == "Vocorum" AND eventMessage CONTAINS "alert tapped"' 2>/dev/null | grep -c 'alert tapped' || true`)}; the hand: ${hand.saw()}`
  await hand.ready()
  // The question iOS asks, so that an alert comes as a banner: allowed without one it would lie in Notification Centre alone.
  await check('he allows alerts', async () => {
    await on('own', `(void window.__TAURI_INTERNALS__.invoke('set_alerts', { on: true }).then((v) => { window.__alerts = v }, (e) => { window.__alerts = String(e) }), 1)`)
    hand.does('allow', '')
    return until('his yes', async () => { const said = await on<string>('own', 'window.__alerts'); return said?.includes('are on') && said }, 40)
  })

  await looked('the app open on a chat: the alert pressed as it comes', async () => {
    await inChat()
    hand.does('banner', 'robin@example.com has ended')
    await ends('robin')
    const said = await usage('robin')
    await sleep(1500); await picture('1-banner')
    return `${said}; ${heard()}`
  })
  sh(`cp /tmp/vocorum-ios-hand/asks/banner*.png "$HOME/vocorum-staging.noindex/probes/sign-in-shots/" 2>/dev/null || true`)
  await looked('the app open on a chat, the alert pressed in Notification Centre', async () => {
    await inChat()
    await ends('wren')
    await sleep(8000)
    hand.does('alert', 'wren@example.com has ended')
    const said = await usage('wren')
    await sleep(1500); await picture('2-open')
    return said
  })
  await looked('the app closed: the alert starts it, on Usage', async () => {
    await inChat()
    await ends('finch')
    await sleep(8000)
    // What iOS starts has none of the test's words, unless its own system has them.
    sh(`xcrun simctl spawn "$udid" launchctl setenv VOCORUM_E2E_DOOR "$data/tmp/door"; xcrun simctl terminate "$udid" dev.xipz.vocorum`)
    await until('the app gone', () => !app().length)
    assert.equal(sh(`xcrun simctl spawn "$udid" launchctl list | grep -c 'UIKitApplication:dev.xipz.vocorum' || true`), '0')
    hand.does('alert', 'finch@example.com has ended')
    await until('the app there again', () => app().some((c) => c.visible), 60)
    await sleep(4000); await picture('3-closed')
    return usage('finch')
  })
  hand.done()
  await end()
}
