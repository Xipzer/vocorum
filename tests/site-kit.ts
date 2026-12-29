// A real web app of a test as an item of a chat's Workspace, at its own address: the page frames it, with no route in between, so a
// browser keeps what it may keep. The hub's own half (its ports, its certificate, the relay) is in workspace-sites.test.ts.
import type { Fold } from './fold-kit.ts'

const sites = new WeakMap<object, string[]>()
export async function publishSite(f: Fold, thread: string, id: string, site: { url: string; port: number }, path = '/') {
  const own = f.hub.workspace.sites as any
  if (!sites.has(own)) {
    const all: string[] = []
    sites.set(own, all)
    own.frameOrigins = () => all
    own.listen = async () => {}
    own.url = (row: { target: number; path: string }) => `http://127.0.0.1:${row.target}${row.path}`
    own.hub = Object.create(own.hub, { privateListener: { value: { sitePorts: [47500, 47999], address: '127.0.0.1' } } })
  }
  sites.get(own)!.push(site.url)
  const said = await fetch(`${f.hub.localUrl}/hub/workspace/${thread}/items/${id}`, { method: 'PUT', headers: { authorization: `Bot ${f.demo.credential}`, 'x-ws-kind': 'site', 'content-type': 'application/json' }, body: JSON.stringify({ port: site.port, path, title: id }) })
  if (!said.ok) throw new Error(await said.text())
}
