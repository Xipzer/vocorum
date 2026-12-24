// From a hub that only its own computer can open to one that the owner's other devices reach: the same as a plain
// `vocorum setup` in a terminal once a private network is there, from Settings, Devices.

import path from 'node:path'
import { HttpError } from './auth.ts'
import { deviceListener, type HubConfig, type HubPaths } from './config.ts'
import type { HubStore } from './store.ts'

/** `browser`: where the browser on this computer opens the hub with no sign-in. The app here would lose its own with the
 *  press, so it sends the person there. `open`: other devices can connect. `network`: what they would come over; null: none is up here. `again`: the app on this computer signs in anew afterwards. */
export type Reach = { state: 'here' | 'opening' | 'open'; network: 'tailscale' | 'wireguard' | null; again: boolean; failed: string | null; browser: string | null }

const JOB = 'reach'

/** `config`: what this hub runs with. The file says so before the hub that listens there has started. */
export async function reach(paths: HubPaths, config: HubConfig, store: HubStore): Promise<Reach> {
  if (deviceListener(config)) return { state: 'open', network: null, again: false, failed: null, browser: null }
  const { jobs } = await import('./discord/local.ts')
  const job = (await jobs(paths)).find((j) => j.name === JOB)
  const { detectNetwork } = await import('./setup.ts')
  const { kind } = await detectNetwork()
  return {
    state: job?.running ? 'opening' : 'here',
    network: kind === 'tailscale' || kind === 'wireguard' ? kind : null,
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
