// From a hub that only its own computer can open to one that the owner's other devices reach: the same as a plain
// `vocorum setup` in a terminal once a private network is there, from Settings, Devices.

import path from 'node:path'
import { HttpError } from './auth.ts'
import { deviceListener, type HubConfig, type HubPaths } from './config.ts'
import { tailscale } from './platform.ts'
import type { HubStore } from './store.ts'

/** `browser`: where the browser on this computer opens the hub with no sign-in. The app here would lose its own with the
 *  press, so it sends the person there. `open`: other devices can connect. `network`: what they would come over; null: none is up here. `again`: the app on this computer signs in anew afterwards. */
export type Reach = { /** Null where the devices would come over something else. */ tailscale: Tailscale | null; state: 'here' | 'opening' | 'open'; network: 'tailscale' | 'wireguard' | null; again: boolean; failed: string | null; browser: string | null }

/** How far Tailscale is on this computer. `sign_in`: its page where he signs in. `phones`: the phones and tablets of the same account. */
export type Tailscale = { is: 'missing' | 'off' | 'signed-out' | 'on'; account: string | null; sign_in: string | null; phones: string[] }

const JOB = 'reach'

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

/** Tailscale, turned on or asked for its sign-in page: the same as `tailscale up`, which waits until he is in. */
export async function wakeTailscale(): Promise<Tailscale> {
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
export async function reach(paths: HubPaths, config: HubConfig, store: HubStore): Promise<Reach> {
  if (deviceListener(config)) return { state: 'open', network: null, tailscale: null, again: false, failed: null, browser: null }
  const { jobs } = await import('./discord/local.ts')
  const job = (await jobs(paths)).find((j) => j.name === JOB)
  const { detectNetwork } = await import('./setup.ts')
  const { kind } = await detectNetwork()
  return {
    state: job?.running ? 'opening' : 'here',
    network: kind === 'tailscale' || kind === 'wireguard' ? kind : null,
    tailscale: kind === 'wireguard' ? null : await tailscaleNow(),
    again: (await store.listDevices()).some((d) => !d.revokedAt && !d.local),
    // A setup that went well started this hub again: one from before is no failure to tell of.
    failed: job && !job.running && Date.parse(job.started) > Date.now() - process.uptime() * 1000 ? job.last || 'It stopped without a reason.' : null,
    browser: config.localAccess === 'open' ? `http://localhost:${config.port}` : null,
  }
}

export async function openToDevices(paths: HubPaths, config: HubConfig, store: HubStore, repo: string): Promise<Reach> {
  const now = await reach(paths, config, store)
  if (now.state !== 'here') return now
  if (!now.network) throw new HttpError(409, 'There is no private network on this computer yet')
  const { detach } = await import('./discord/local.ts')
  const { serviceManager } = await import('./platform.ts')
  // It starts the hub again, so it is a job of its own.
  await detach(paths, JOB, ['setup', '--yes', '--no-pair', '--no-agent'], { cli: path.join(repo, 'bin/vocorum.js'), unit: (await serviceManager()) !== null })
  return { ...now, state: 'opening', failed: null }
}
