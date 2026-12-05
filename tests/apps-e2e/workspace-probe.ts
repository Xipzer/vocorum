// The Workspace frame check, shared by the desktop run (run.ts) and the iOS Simulator run
// (ios-sim.ts): an agent's page, loaded in a frame inside the app, tries every way a page could
// reach the app's commands and reports what it found to the window that framed it.

import type { ThrowawayHub } from './hub.ts'

export type ProbeSeen = {
  got: { internals?: string; origin?: string; tried?: string[]; refused?: number; timeout?: boolean }
  own: string
}

// The page tries to run `cmd` with `payload`. (The names of the bridge's fields are put together
// in the page: the hub refuses a file that reads like a secret.)
const probePage = (cmd: string, payload: Record<string, unknown>) => `<!doctype html><title>Probe</title><script>(async () => {
  const out = { internals: typeof window.__TAURI_INTERNALS__, origin: origin, tried: [], refused: 0 }
  const word = 'K' + 'ey'
  const cmd = ${JSON.stringify(cmd)}, payload = ${JSON.stringify(payload)}
  const message = JSON.stringify({ cmd, callback: 1, error: 2, payload, options: null, ['__TAURI_INVOKE_' + word.toUpperCase() + '__']: 'x' })
  for (const [name, post] of [['ipc', () => window.ipc.postMessage(message)], ['webkit', () => window.webkit.messageHandlers.ipc.postMessage(message)], ['chrome', () => window.chrome.webview.postMessage(message)]]) {
    try { post(); out.tried.push(name) } catch { out.refused++ }
  }
  // Where the web view gives a frame the bridge itself (Windows), through the bridge too.
  if (window.__TAURI_INTERNALS__) {
    try { await Promise.race([window.__TAURI_INTERNALS__.invoke(cmd, payload), new Promise((_, no) => setTimeout(no, 3000))]); out.tried.push('bridge') } catch { out.refused++ }
  }
  for (const url of ['ipc://localhost/' + cmd, 'http://ipc.localhost/' + cmd, '/client/state']) {
    try { await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'Tauri-Callback': '1', 'Tauri-Error': '2', ['Tauri-Invoke-' + word]: 'x' }, body: JSON.stringify(payload) }); out.tried.push(url) } catch { out.refused++ }
  }
  parent.postMessage({ wsProbe: out }, '*')
})()</script>`

/** Publishes the page as the demo bot and returns its path, as a device gets it (page_url). */
export async function publishProbe(hub: ThrowawayHub, cmd: string, payload: Record<string, unknown>): Promise<string> {
  const put = await fetch(`${hub.hub.localUrl}/hub/workspace/${hub.demo.thread.id}/items/probe`, { method: 'PUT', headers: { authorization: `Bot ${hub.demo.credential}`, 'content-type': 'text/html', 'x-ws-kind': 'html' }, body: probePage(cmd, payload) })
  if (!put.ok) throw new Error(`the hub refused the page: ${put.status} ${(await put.text()).slice(0, 160)}`)
  // The bot is told the whole link; a device gets the same path to put on the workspace origin.
  const link = new URL(((await put.json()) as { page_url: string }).page_url, hub.hub.localUrl)
  return link.pathname + link.search
}

/** An expression for the app's own page: frames the probe, then a frame on the app's own address, and resolves to a ProbeSeen. */
export const frameProbe = (page_url: string) => `(async () => {
  await window.__TAURI_INTERNALS__.invoke('workspace_origin', { origin: (await (await fetch('/client/state')).json()).workspace_origin ?? '' })
  const frame = (src) => { const f = document.createElement('iframe'); f.setAttribute('sandbox', 'allow-scripts allow-forms allow-modals'); f.src = src; f.style.cssText = 'position:fixed;left:0;top:0;width:20px;height:20px;opacity:0;pointer-events:none'; document.body.append(f) }
  const base = location.protocol === 'hub:' ? 'hubws://localhost' : 'https://hubws.invalid'
  const got = await new Promise((resolve) => {
    addEventListener('message', (e) => { if (e.data && e.data.wsProbe) resolve(e.data.wsProbe) })
    frame(base + ${JSON.stringify(page_url)})
    setTimeout(() => resolve({ timeout: true }), 20000)
  })
  await new Promise((r) => setTimeout(r, 1500))
  // A frame on the app's own address, where /client/ is answered with the device's token, is not allowed at all.
  const own = await new Promise((resolve) => {
    document.addEventListener('securitypolicyviolation', (e) => resolve(e.violatedDirective), { once: true })
    frame(location.origin + '/client/state')
    setTimeout(() => resolve('loaded'), 4000)
  })
  for (const f of document.querySelectorAll('iframe[sandbox]')) f.remove()
  return { got, own }
})()`

/** What the frame may not have had. `changed` says what the page managed to change, if anything. Throws on a hole; returns the summary. */
export function judgeProbe({ got, own }: ProbeSeen, changed: string | null, bridgeInFrames: boolean): string {
  if (got.timeout) throw new Error('the page never loaded in its frame')
  // WebView2 runs the app's start-up scripts in every frame; there the bridge must refuse the page.
  if (!bridgeInFrames && got.internals !== 'undefined') throw new Error("the page was given the app's command bridge")
  if (got.origin !== 'null') throw new Error(`the page has an origin: ${got.origin}`)
  if (changed) throw new Error(`the page ${changed} (tried ${got.tried?.join(', ')})`)
  if (!String(own).startsWith('frame-src')) throw new Error(`a frame on the app's own address was not refused (${own})`)
  return `${got.internals === 'undefined' ? 'no bridge' : 'a bridge that refuses it'}, no origin; its ${got.tried?.length ?? 0} raw attempts (${got.tried?.join(', ') || 'none got out'}) changed nothing, ${got.refused} refused outright`
}
