// A backup brought back in the app: a new hub, on a computer that is new or was set up anew, looks once whether one lies on a
// drive or in a cloud folder. After one press and its key the night is laid out beside the hub's folder, and a program of its own
// puts it in this hub's place, as `vocorum restore` does (onboard-cli.ts). What was here is moved aside, never deleted.

import fs from 'node:fs'
import type http from 'node:http'
import path from 'node:path'
import { HttpError } from './auth.ts'
import { isBackup, readManifest } from './backup.ts'
import type { BackFound, BackView } from './bring-back-types.ts'
import { firstTime, type Viewer } from './client-api.ts'
import { hubPaths, loadConfig } from './config.ts'
import type { Hub } from './hub.ts'
import { caFiles } from './ca.ts'
import { lastNight } from './last-night.ts'
import { beforeItRuns, canSave, type Place, readMoved, runsNow } from './moved.ts'
import { isFolder, keyFile, places, readChoice, unpack } from './night-copy.ts'
import { rehearsal } from './rehearsal.ts'
import { storeIn } from './restic.ts'

const JOB = 'bring-back', ROUTE = '/client/backup/back'
const FOLDERS = 100
// A night that was opened holds the hub's keys, unlocked: it does not lie there for a page that was left open.
const OPEN_MS = 15 * 60_000
const FAILED = 'It could not be brought back. This hub is as it was.'

const HOUR = 3_600_000
/** The backup in a folder. What its nights say of themselves is locked, so when the last one was made is read off its file: not
 *  where all of it was copied there at once, and every file is as old as that. */
async function nightIn(folder: string): Promise<{ at?: number } | null> {
  const store = storeIn(folder)
  if (!store) return null
  const nights = path.join(store, 'snapshots')
  const made = await Promise.all((await fs.promises.readdir(nights)).map((name) => fs.promises.stat(path.join(nights, name)).then((s) => s.mtimeMs)))
  if (!made.length) return null
  const at = Math.max(...made), { mtimeMs } = await fs.promises.stat(path.join(store, 'config'))
  return at - mtimeMs > HOUR ? { at } : {}
}

export class BringBack {
  private found: BackFound[] = []
  private looked: Promise<void> | null = null
  private looking = false
  private now: Pick<BackView, 'stage' | 'at' | 'beside' | 'saves' | 'signIn' | 'port' | 'failed'> = {}
  private night: Awaited<ReturnType<typeof unpack>> | null = null
  /** What is put back: that night, or a whole backup where it lies. */
  private dir: string | null = null
  private closes: NodeJS.Timeout | undefined
  private asking: Promise<unknown> | null = null
  /** Where the hub still runs, and what opens the backup it saves into. */
  private last: { name: string; place: Place; folder: string; key: string } | null = null
  /** Counts what was opened and left again. */
  private turn = 0
  /** Whether the job on the list is to be asked how it went: the one of this hub's last start, or the one begun now. */
  private asksJob = true

  constructor(private readonly hub: Hub, readonly begin = async (dir: string, here: boolean) => {
    const { detach } = await import('./discord/local.ts'), { keptByService } = await import('./setup.ts')
    await detach(hub.options.paths, JOB, ['restore', dir, '--replace', ...(here ? ['--here'] : [])], { unit: await keptByService(hub.options.paths) })
  }) {}

  stop() {
    if (this.now.stage !== 'starting') this.leave()
  }

  private waits() {
    clearTimeout(this.closes)
    this.closes = setTimeout(() => this.leave(), OPEN_MS).unref()
  }

  private leave(now: BringBack['now'] = {}) {
    clearTimeout(this.closes)
    this.turn++
    this.asksJob = false
    // What still asks the other hub proves with this one's key who it is.
    const { night } = this
    if (this.asking) void this.asking.finally(() => night?.gone())
    else night?.gone()
    this.night = null
    this.last = null
    this.now = now
  }

  /** Nothing of his is in it yet, and it never made a backup of its own elsewhere, which would be found here. */
  private async isNew(v: Viewer): Promise<boolean> {
    const { paths } = this.hub.options
    if (rehearsal() || readMoved(paths) || readChoice(paths).folder || fs.existsSync(keyFile(paths))) return false
    const { first_steps, first_days } = firstTime(await this.hub.store.listDevices(), v.userId)
    if (!first_steps || !first_days) return false
    // What anybody wrote would be moved aside with this hub.
    const { prisma } = this.hub.twin, people = await prisma.user.findMany({ where: { bot: false }, select: { id: true } })
    return (await prisma.message.findFirst({ where: { authorId: { in: people.map((p) => p.id) }, type: { in: [0, 19] } }, select: { id: true } })) === null
  }

  /** Once; again when he asks for it, for a drive that was put in since. On a Mac only then: the system asks him about each place. */
  private look(again = false) {
    if (!again && process.platform === 'darwin') return
    if (this.looked && (!again || this.looking)) return
    this.looking = true
    this.looked = (async () => {
      const found: BackFound[] = []
      for (const place of await places()) {
        if (!(await isFolder(place.path))) continue
        const within = (await fs.promises.readdir(place.path, { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory() && !e.name.startsWith('.')).slice(0, FOLDERS)
        for (const folder of [place.path, ...within.map((e) => path.join(place.path, e.name))]) {
          const night = await nightIn(folder).catch(() => null)
          if (night && !found.some((f) => storeIn(f.folder) === storeIn(folder))) found.push({ name: place.name, folder, ...night })
        }
      }
      this.found = found.sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
    })().catch((error: Error) => console.error('[backup]', error.message)).finally(() => { this.looking = false })
  }

  /** The job has ended, and this hub is still, or again, the one that answers. */
  private async jobFailed(): Promise<boolean> {
    const { jobs } = await import('./background-jobs.ts')
    const job = (await jobs(this.hub.options.paths)).find((j) => j.name === JOB)
    return job !== undefined && !job.running
  }

  private async view(): Promise<BackView> {
    if (this.asksJob && await this.jobFailed()) this.leave({ failed: FAILED })
    return { offered: true, found: this.found, looking: this.looking, ...this.now }
  }

  private async open(folder: string, key: string) {
    this.leave({ stage: 'opening' })
    const turn = this.turn
    try {
      const { paths } = this.hub.options
      const whole = storeIn(folder) ? null : isBackup(folder)
      const night = whole ? null : await unpack(paths, folder, { ask: async () => { if (!key) throw new Error('This backup needs its key.'); return key } })
      if (turn !== this.turn) return night?.gone()
      this.night = night
      const dir = this.dir = whole ?? this.night!.dir, config = loadConfig(hubPaths(dir))
      if (!config) throw new Error('That backup cannot be read.')
      const made = this.night?.at ?? readManifest(dir)?.created
      const here = { at: made ? +new Date(made) : undefined, ...(config.port !== this.hub.options.config.port && { port: config.port }) }
      const now = await runsNow(paths, dir), beside = now && beforeItRuns(now.place, now.went, now.there) ? now : null
      const saves = beside?.there?.can === true && night !== null && await canSave(caFiles(hubPaths(dir).ca), beside.name, beside.place, night.store)
      if (turn !== this.turn) return
      if (beside && saves) this.last = { name: beside.name, place: beside.place, folder, key }
      this.waits()
      this.now = { ...here, stage: 'asks', ...(config.localAccess !== 'open' && { signIn: true as const }), ...(beside && { beside: beside.name.replace(/\..*\.ts\.net$/, ''), ...(saves && { saves }) }) }
    } catch (error) {
      if (turn === this.turn) this.leave({ failed: (error as Error).message })
    }
  }

  /** The hub that still runs saves once more and takes nothing from then on; what it saved comes in the place of what was opened. */
  private async lastOne(v: Viewer): Promise<boolean> {
    const { last, night } = this, turn = this.turn
    if (!last || !night) return true
    const came = await lastNight(this.hub.options.paths, night, { folder: last.folder, key: async () => last.key, now: last, stopped: () => turn !== this.turn })
    if (turn !== this.turn) return came?.gone(), false
    if (!came) return false
    this.night = came
    this.dir = came.dir
    // Saving takes its time: somebody may have written here meanwhile.
    if (await this.isNew(v).catch(() => false)) return true
    this.leave({ failed: 'This hub is in use by now. Nothing was changed.' })
    return false
  }

  private async begins(here: boolean) {
    // The job takes it over; this hub ends in a moment. It asks where the hub runs once more, and stops where that is news.
    clearTimeout(this.closes)
    this.night?.left()
    this.now = { ...this.now, stage: 'starting' }
    await this.begin(this.dir!, here).then(() => { this.asksJob = true }, (error: Error) => {
      console.error('[backup]', error.message)
      this.leave({ failed: FAILED })
    })
  }

  async handleClient(req: http.IncomingMessage, pathname: string, v: Viewer): Promise<BackView | undefined> {
    if (pathname !== ROUTE) return undefined
    const method = req.method ?? 'GET'
    const his = this.hub.access.isHubOwner(v.userId) && this.hub.localOpen(req), offered = his && (this.now.stage !== undefined || await this.isNew(v))
    if (method === 'GET') {
      // Why it did not come is heard also where it is offered no more.
      if (!offered) return his && this.now.failed ? this.view() : { offered: false, found: [], looking: false }
      this.look(new URL(req.url ?? '/', 'http://hub').searchParams.has('again'))
      return this.view()
    }
    if (!offered && !(his && method === 'DELETE')) throw new HttpError(403, 'Only a new hub takes a backup in its place, at its own computer')
    const { readJson } = await import('./http.ts')
    if (method === 'DELETE') {
      if (this.now.stage !== 'starting') this.leave()
      return this.view()
    }
    if (method !== 'POST') return undefined
    const body = await readJson(req)
    if (this.now.stage === 'asks' && body['go'] === true) {
      // Said before anything is waited for: a second press finds it on its way.
      const asked = this.now, { beside, saves, ...now } = asked
      this.now = { ...now, beside, stage: saves ? 'saving' : 'starting' }
      if (!(await this.isNew(v).catch(() => false))) {
        this.now = asked
        throw new HttpError(409, 'This hub is in use by now. Nothing was changed.')
      }
      if (!saves) await this.begins(beside !== undefined)
      else {
        clearTimeout(this.closes)
        const turn = this.turn, asking = this.asking = this.lastOne(v).catch((error: Error) => (console.error('[backup]', error.message), false))
        void asking.then((came) => {
          this.asking = null
          if (turn !== this.turn) return
          if (came) return this.begins(true)
          // It goes on there. Whether what was opened before is to come all the same, he says.
          this.now = { ...asked, saves: false }
          this.waits()
        })
      }
      return this.view()
    }
    if (this.now.stage && this.now.stage !== 'asks') return this.view()
    const folder = typeof body['folder'] === 'string' ? body['folder'].trim() : '', key = typeof body['key'] === 'string' ? body['key'].trim() : ''
    if (!path.isAbsolute(folder)) throw new HttpError(400, 'Type the full path of the folder.')
    void this.open(folder, key)
    return this.view()
  }
}
