// From a hub that only its own computer can open to one that the owner's other devices reach: the same as a plain
// `vocorum setup` in a terminal once a private network is there, from Settings, Devices.

import path from 'node:path'
import { HttpError } from './auth.ts'
import { deviceListener, type HubConfig, type HubPaths } from './config.ts'
import { canWay } from './own-way-fetch.ts'
import { keptWay, type OwnWay } from './own-way.ts'
import { tailscale } from './platform.ts'
import type { HubStore } from './store.ts'

/** `browser`: where the browser on this computer opens the hub with no sign-in. The app here would lose its own with the
 *  press, so it sends the person there. `open`: other devices can connect. `network`: what they would come over; null: none is up here. `again`: the app on this computer signs in anew afterwards. */
export type Reach = { /** Null where the devices would come over something else. */ tailscale: Tailscale | null; state: 'here' | 'opening' | 'open'; network: 'tailscale' | 'wireguard' | null; again: boolean; failed: string | null; browser: string | null }

/** How far Tailscale is on this computer. `own`: it has none, and the hub gets in as a device of its own (own-way.ts). `other`: the account that signed in is not the one of the hub's devices. `sign_in`: its page where he signs in. `phones`: the phones and tablets of the same account. */
export type Tailscale = { own?: true; /** He is in, and his network waits for his yes to this device, on the page at `sign_in`. */ asks?: true; /** Its name, where a certificate for it will put that into a public list. */ listed?: string; other?: string; is: 'missing' | 'off' | 'signed-out' | 'on'; account: string | null; sign_in: string | null; phones: string[]; why?: string }

const JOB = 'reach', APPROVE = 'https://login.tailscale.com/admin/machines'

type Peer = { UserID?: number; OS?: string; DNSName?: string; HostName?: string; Tags?: string[] }
type Status = { BackendState?: string; AuthURL?: string; Self?: Peer; Peer?: Record<string, Peer> | null; User?: Record<string, { LoginName?: string }> }

export async function tailscaleNow(): Promise<Tailscale> {
  const none = { account: null, sign_in: null, phones: [] }
  const answer = await tailscale(['status', '--json']).then((r) => r.stdout, (e: { code?: unknown }) => (e.code === 'ENOENT' ? null : ''))
  if (answer === null) return { is: 'missing', ...none }
  let s: Status = {}
  try { s = JSON.parse(answer || '{}') as Status } catch { /* It runs, and says nothing of use. */ }
  if (s.BackendState === 'NeedsLogin') return { is: 'signed-out', ...none, sign_in: /^https:\/\/\S+$/.test(s.AuthURL ?? '') ? s.AuthURL! : null }
  if (s.BackendState !== 'Running') return { is: 'off', ...none }
  const own = s.Self?.UserID
  return {
    is: 'on', sign_in: null,
    // A computer that belongs to a tag and to nobody has no account to name.
    account: own === undefined || s.Self?.Tags?.length ? null : s.User?.[String(own)]?.LoginName ?? null,
    phones: Object.values(s.Peer ?? {}).filter((p) => p.UserID === own && !p.Tags?.length && /^(ios|android)$/i.test(p.OS ?? '')).map((p) => p.DNSName?.split('.')[0] || p.HostName || 'Your phone'),
  }
}

/** The hub's own device, told as the computer's Tailscale is. */
function ownNow(way: OwnWay): Tailscale {
  const { is, login, url, phones, why, certs, name } = way.now, listed = certs && name && { listed: name }
  if (is === 'asks') return { own: true, is: 'signed-out', asks: true, account: login, sign_in: APPROVE, phones: [] }
  if (is === 'on') return { own: true, is: 'on', account: login, sign_in: url, phones, ...listed }
  return { own: true, is: is === 'off' ? 'missing' : 'signed-out', account: null, sign_in: url, phones: [], ...(is === 'other' && login && { other: login, ...listed }), ...(is === 'failed' && why && { why }) }
}
/** The computer's own where it has one, unless the hub is in already by itself. */
async function howFar(paths: HubPaths, way: OwnWay): Promise<Tailscale> {
  if (keptWay(paths)) void way.start()
  await way.settled()
  if (way.now.is !== 'off') return ownNow(way)
  const now = await tailscaleNow()
  return now.is === 'missing' && canWay() ? ownNow(way) : now
}

/** Tailscale, turned on or asked for its sign-in page: the same as `tailscale up`, which waits until he is in. */
export async function wakeTailscale(paths: HubPaths, way: OwnWay): Promise<Tailscale> {
  if ((await howFar(paths, way)).own) {
    const now = await way.signIn()
    if (now.is === 'failed') throw new HttpError(409, now.why ?? 'Tailscale was not turned on.')
    // Asked and not refused: on a slow line its page takes longer, and the look every few seconds shows it.
    if (now.is !== 'on' && !now.url) throw new HttpError(409, 'Tailscale has not answered yet. Its sign-in comes here once it does.')
    return ownNow(way)
  }
  let ended: Error | null = null
  tailscale(['up'], 10 * 60_000).catch((e: Error) => { ended = e })
  for (let i = 0; i < 20; i++) {
    await new Promise((done) => setTimeout(done, 500))
    const now = await tailscaleNow()
    if (now.is === 'on' || now.sign_in) return now
    if (ended) break
  }
  // Asked and not refused: on a slow line its page takes longer, and the look every few seconds shows it.
  if (!ended) throw new HttpError(409, 'Tailscale has not answered yet. Its sign-in comes here once it does.')
  if (process.platform === 'linux' && /not running|doesn't appear to be running/.test(String((ended as Error & { stderr?: unknown }).stderr))) throw new HttpError(409, 'Tailscale is installed here and does not run. Run there: sudo systemctl enable --now tailscaled')
  throw new HttpError(409, process.platform === 'linux' ? 'This computer wants its administrator for that. Run there: sudo tailscale up' : 'Open Tailscale on this computer and sign in there.')
}

/** `config`: what this hub runs with. The file says so before the hub that listens there has started. */
export async function reach(paths: HubPaths, config: HubConfig, store: HubStore, way: OwnWay): Promise<Reach> {
  const listener = deviceListener(config)
  if (listener?.own) await way.settled()
  if (listener && (!listener.own || way.serves(listener))) return { state: 'open', network: null, tailscale: null, again: false, failed: null, browser: null }
  const { jobs } = await import('./discord/local.ts')
  const job = (await jobs(paths)).find((j) => j.name === JOB)
  const { detectNetwork } = await import('./setup.ts')
  const tailscale = await howFar(paths, way), kind = tailscale.own ? (tailscale.is === 'on' ? 'tailscale' : null) : (await detectNetwork()).kind
  return {
    state: job?.running ? 'opening' : 'here',
    network: kind === 'tailscale' || kind === 'wireguard' ? kind : null,
    tailscale: kind === 'wireguard' ? null : tailscale,
    again: (await store.listDevices()).some((d) => !d.revokedAt && !d.local),
    // A setup that went well started this hub again: one from before is no failure to tell of.
    failed: job && !job.running && Date.parse(job.started) > Date.now() - process.uptime() * 1000 ? job.last || 'It stopped without a reason.' : null,
    browser: config.localAccess === 'open' ? `http://localhost:${config.port}` : null,
  }
}

export async function openToDevices(paths: HubPaths, config: HubConfig, store: HubStore, repo: string, way: OwnWay, account?: string): Promise<Reach> {
  if (account) way.take(account)
  const now = await reach(paths, config, store, way)
  if (now.state !== 'here') return now
  if (!now.network) throw new HttpError(409, 'There is no private network on this computer yet')
  if (now.tailscale?.listed) way.mayList()
  const { detach } = await import('./discord/local.ts')
  const { serviceManager } = await import('./platform.ts')
  // It starts the hub again, so it is a job of its own.
  await detach(paths, JOB, ['setup', '--yes', '--no-pair', '--no-agent'], { cli: path.join(repo, 'bin/vocorum.js'), unit: (await serviceManager()) !== null })
  return { ...now, state: 'opening', failed: null }
}
