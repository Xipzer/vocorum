// Leaving: `vocorum export` writes everything you can read into plain files
// any program opens, and `vocorum uninstall` takes the hub off this machine.
//
// The export holds every server's channels and threads and your own direct
// messages (never other people's), each as Markdown to read and JSON Lines to
// process, every stored file under its own name, and who is who. It needs
// nothing from Vocorum to read.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { deviceListener, type HubConfig, type HubPaths } from './config.ts'
import { folderOwner, runningPid } from './folder-owner.ts'
import { componentText } from './message-words.ts'

type Row = Record<string, unknown>
type Carried = { id: string; filename: string }
type Said = { content?: string; components?: unknown; attachments?: Carried[]; poll?: { question?: { text?: string }; answers?: Array<{ poll_media?: { text?: string } }> }; message_snapshots?: Array<{ message?: Said } | null> }
const parsed = <T>(json: unknown, none: T) => (json ? JSON.parse(String(json)) as T : none)
// All that is written in a message: its text, then its callouts and tables, a poll, and what it forwards, as a quote.
const wordsOf = ({ content, components, poll, message_snapshots }: Said): string => [
  content, componentText(components), poll?.question?.text, ...(poll?.answers ?? []).map((a) => `- ${a.poll_media?.text ?? ''}`),
  ...(message_snapshots ?? []).map((s) => wordsOf(s?.message ?? {}).replace(/^(?=[^])/gm, '> ')),
].filter(Boolean).join('\n')
const safe = (name: string) => (name.replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '-').replace(/^[.\s-]+|[.\s]+$/g, '').slice(0, 80) || 'unnamed')

export async function exportHub(config: HubConfig, paths: HubPaths, dir: string) {
  const started = performance.now()
  if (fs.existsSync(dir) && fs.readdirSync(dir).length) throw new Error(`${dir} is not empty. Give a new folder.`)
  if (path.resolve(dir).startsWith(path.resolve(paths.root) + path.sep)) throw new Error('Put the export outside the hub folder: uninstall may delete that folder.')
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const { openSqlite } = await import('./sqlite.ts')
  const { THREAD_TYPES } = await import('./access.ts')
  const twin = openSqlite(paths.twinDb)
  const hub = openSqlite(paths.hubDb)
  try {
    const rows = async (db: typeof twin, sql: string, args: Array<string | number> = []) => (await db.execute({ sql, args })).rows as Row[]
    const users = new Map((await rows(twin, 'SELECT id, username, globalName, bot FROM User')).map((u) => [String(u['id']), u]))
    const name = (id: string) => {
      const u = users.get(id)
      return u ? String(u['globalName'] ?? u['username']) : id
    }
    const files = new Map((await rows(hub, 'SELECT id, filename FROM attachments')).map((a) => [String(a['id']), String(a['filename'])]))
    const dms = (await rows(hub, 'SELECT channel_id, user_a, user_b, machine FROM dm_channels WHERE user_a = ? OR user_b = ?', [config.ownerUserId, config.ownerUserId]).catch(() => [])) as Row[]
    const guilds = await rows(twin, 'SELECT id, name FROM Guild ORDER BY createdAt')
    const channels = await rows(twin, 'SELECT id, guildId, type, name, parentId, position FROM Channel ORDER BY position, id')
    const byId = new Map(channels.map((c) => [String(c['id']), c]))
    let messages = 0
    let copied = 0
    const written = { channels: 0, threads: 0 }
    const missing: string[] = []

    // Names are used more than once (threads mostly): each channel gets a name of its own in its
    // folder, also where a disk takes capitals and small letters for the same. The later ones carry their id.
    const taken = new Set<string>()
    const named = (folder: string, channel: Row) => {
      const id = String(channel['id'])
      const name = safe(String(channel['name'] ?? id))
      const free = [name, `${name} ${id}`].find((n) => !taken.has(path.join(folder, n).toLowerCase()))!
      taken.add(path.join(folder, free).toLowerCase())
      return free
    }

    const write = async (folder: string, as: string, channel: Row, title: string) => {
      const list = await rows(twin, 'SELECT id, authorId, content, components, timestamp, editedTimestamp, attachments, embeds, extra, messageReference, pinned FROM Message WHERE channelId = ? ORDER BY length(id), id', [String(channel['id'])])
      if (!list.length) return
      fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
      const base = path.join(folder, as)
      const md: string[] = [`# ${title}`, '']
      const jsonl: string[] = []
      let day = ''
      for (const m of list) {
        const id = String(m['id'])
        const at = String(m['timestamp'] ?? '')
        const author = String(m['authorId'])
        const components = parsed<unknown[]>(m['components'], []), { poll, message_snapshots } = parsed<Said>(m['extra'], {})
        const words = wordsOf({ content: String(m['content'] ?? ''), components, poll, message_snapshots }).replace(/<@!?(\d+)>/g, (_, u: string) => `@${name(u)}`)
        const attached: Array<{ id: string; filename: string; path: string | null }> = []
        for (const a of [...parsed<Carried[]>(m['attachments'], []), ...(message_snapshots ?? []).flatMap((s) => s?.message?.attachments ?? [])]) {
          const stored = files.get(a.id)
          const from = stored ? path.join(paths.root, 'attachments', a.id, stored) : null
          if (from && fs.existsSync(from)) {
            const folder = path.join(dir, 'files', id)
            fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
            const name = safe(a.filename)
            // Several pasted pictures of one message are all called image.png.
            const to = path.join(folder, fs.existsSync(path.join(folder, name)) ? `${a.id} ${name}` : name)
            try {
              fs.linkSync(from, to)
            } catch {
              // Never onto a file that is there: it may be a link to one the hub keeps.
              fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL)
            }
            copied++
            attached.push({ id: a.id, filename: a.filename, path: path.relative(dir, to) })
          } else {
            missing.push(`${a.filename} (message ${id})`)
            attached.push({ id: a.id, filename: a.filename, path: null })
          }
        }
        if (at.slice(0, 10) !== day) {
          day = at.slice(0, 10)
          md.push(`## ${day}`, '')
        }
        md.push(`**${name(author)}** ${at.slice(11, 16)}${m['editedTimestamp'] ? ' (edited)' : ''}${Number(m['pinned']) ? ' (pinned)' : ''}`)
        if (words) md.push(words)
        for (const a of attached) md.push(a.path ? `[${a.filename}](${path.relative(folder, path.join(dir, a.path)).split(path.sep).join('/')})` : `${a.filename} (not stored on the hub)`)
        md.push('')
        jsonl.push(JSON.stringify({ id, channel_id: String(channel['id']), author: { id: author, name: name(author) }, timestamp: at, edited_timestamp: m['editedTimestamp'] ?? null, content: String(m['content'] ?? ''), attachments: attached, embeds: parsed(m['embeds'], []), components, ...(poll && { poll }), ...(message_snapshots && { message_snapshots }), reply_to: m['messageReference'] ? (JSON.parse(String(m['messageReference'])) as { message_id?: string }).message_id ?? null : null, pinned: Boolean(Number(m['pinned'])) }))
        messages++
      }
      fs.writeFileSync(`${base}.md`, `${md.join('\n')}\n`, { mode: 0o600 })
      fs.writeFileSync(`${base}.jsonl`, `${jsonl.join('\n')}\n`, { mode: 0o600 })
      if (THREAD_TYPES.has(Number(channel['type']))) written.threads++
      else if (Number(channel['type']) !== 1) written.channels++
    }

    for (const g of guilds) {
      const root = path.join(dir, 'servers', safe(String(g['name'])))
      for (const c of channels.filter((c) => c['guildId'] === g['id'] && !THREAD_TYPES.has(Number(c['type'])) && Number(c['type']) !== 4)) {
        const category = c['parentId'] ? byId.get(String(c['parentId'])) : null
        const folder = category ? path.join(root, safe(String(category['name']))) : root
        const as = named(folder, c)
        await write(folder, as, c, `#${c['name']} in ${g['name']}`)
        const threads = path.join(folder, `${as} threads`)
        for (const t of channels.filter((t) => THREAD_TYPES.has(Number(t['type'])) && t['parentId'] === c['id'])) await write(threads, named(threads, t), t, `${t['name']} (a thread in #${c['name']})`)
      }
    }
    for (const dm of dms) {
      const other = String(dm['user_a']) === config.ownerUserId ? String(dm['user_b']) : String(dm['user_a'])
      const channel = byId.get(String(dm['channel_id']))
      const folder = path.join(dir, 'direct messages')
      const row = { ...channel, name: dm['machine'] ? `${name(other)} on ${dm['machine']}` : name(other) }
      if (channel) await write(folder, named(folder, row), row, `Direct messages with ${name(other)}`)
    }
    const people = [...users.values()].map((u) => ({ id: String(u['id']), username: String(u['username']), name: u['globalName'] ?? null, bot: Boolean(Number(u['bot'])) }))
    fs.writeFileSync(path.join(dir, 'people.json'), `${JSON.stringify(people, null, 1)}\n`, { mode: 0o600 })
    fs.writeFileSync(
      path.join(dir, 'README.txt'),
      [
        `Exported from a Vocorum hub on ${new Date().toISOString().slice(0, 10)}.`,
        '',
        'servers/<server>/<category>/<channel>.md      to read: one file per channel, oldest first (no category folder when it has none)',
        'servers/<server>/.../<channel>.jsonl          to process: one message per line (JSON)',
        'servers/<server>/.../<channel> threads/       the channel\'s threads, the same way',
        'direct messages/                              your own direct messages',
        'files/<message id>/<file name>                every stored file, linked from the messages',
        'people.json                                   who each id is',
        '',
        'When a name is used again in the same folder, the later ones have their id in the name.',
        'Other people\'s direct messages are not included.',
        ...(missing.length ? ['', `${missing.length} files were never stored on the hub (they stayed on Discord or were lost there):`, ...missing.slice(0, 200).map((m) => `  ${m}`)] : []),
        '',
      ].join('\n'),
      { mode: 0o600 },
    )
    return { dir, messages, files: copied, files_missing: missing.length, servers: guilds.length, channels: written.channels, threads: written.threads, direct_messages: dms.length, seconds: (performance.now() - started) / 1000 }
  } finally {
    twin.close()
    hub.close()
  }
}

/** The folder holds nothing but what was downloaded and made from it: no file changed or added, a `.env` neither, no commit of one's own, and no other checkout that lives from its history. */
async function onlyACopy(repo: string): Promise<boolean> {
  const { git } = await import('./git.ts')
  try {
    if ((await git(repo, ['rev-parse', '--show-prefix'])) || (await git(repo, ['stash', 'list'])) || (await git(repo, ['log', '--branches', 'HEAD', '--not', '--remotes', '--format=%h']))) return false
    // A version that was put off waits built in the hub's own folder (updates.ts), and goes with it.
    if ((await git(repo, ['worktree', 'list', '--porcelain'])).split('\n').filter((line) => line.startsWith('worktree ') && !/\/updates\/build-[0-9a-f]{12}$/.test(line)).length !== 1) return false
    const there = (await git(repo, ['status', '--porcelain', '--ignored'])).split('\n').filter(Boolean)
    return there.every((line) => /^!! (?:.*\/)?(?:node_modules|dist)\/$/.test(line))
  } catch {
    return false
  }
}

/** The copies OpenCode's service made of this one program. */
export function copiesOf(program: string, cache: string): string[] {
  const { size } = fs.statSync(program)
  const names = fs.existsSync(cache) ? fs.readdirSync(cache).filter((name) => /^opencode-service-\d+-\w+\.exe$/.test(name)) : []
  return names.map((name) => path.join(cache, name)).filter((file) => fs.statSync(file, { throwIfNoEntry: false })?.size === size)
}

/** Those of a version that was replaced; on Windows each update left 260 MB. One that still runs cannot be removed, and stays. */
export function dropCopies(old: string | null, now: string | null, cache = path.join(os.homedir(), '.cache/opencode')) {
  const kept = now ? copiesOf(now, cache) : []
  for (const file of old ? copiesOf(old, cache) : []) if (!kept.includes(file)) try { fs.rmSync(file) } catch {}
}

/** What Kimaki put among the plugins of this person's OpenCode for the programs in this hub's folder. Without them it would look for what is gone at every start. */
function pluginsFor(programs: string): string[] {
  if (!fs.existsSync(programs)) return []
  // Kimaki ran as a service: a folder named in this shell alone was not its own.
  const named = process.env['OPENCODE_CONFIG_DIR'], usual = path.join(process.env['XDG_CONFIG_HOME'] || path.join(os.homedir(), '.config'), 'opencode')
  const from = [programs, fs.realpathSync(programs)].map((dir) => `\nexport { default } from "${pathToFileURL(dir).href}/`)
  return [...new Set([named ? path.resolve(named) : usual, usual])].flatMap((home) => ['vocorum-kimaki', 'kimaki', 'kimaki-anthropic'].map((name) => path.join(home, 'plugins', name))).filter((dir) => {
    try {
      const text = fs.readFileSync(path.join(dir, 'index.js'), 'utf8')
      return text.startsWith('// Generated by Kimaki') && from.some((at) => text.includes(at))
    } catch { return false }
  })
}

/** The hubs that `vocorum restore --replace` moved aside (backup.ts). */
const namesIn = (dir: string) => { try { return fs.readdirSync(dir) } catch { return [] } }
const asideOf = (paths: HubPaths) => {
  const root = path.resolve(paths.root), name = `${path.basename(root)}.before-restore-`
  return namesIn(path.dirname(root)).filter((other) => other.startsWith(name)).map((other) => path.join(path.dirname(root), other))
}

// One that was stopped takes up to its 5 s to end, and has the folder until then.
const ended = async (paths: HubPaths) => { for (let i = 0; i < 50 && folderOwner(paths); i++) await new Promise((resolve) => setTimeout(resolve, 200)) }

// One that was only just starting is not known yet to its own `service stop`, which says nothing of it, and would run on without its files.
async function endServer(file: string) {
  const { execFile } = await import('node:child_process')
  // It names itself by the resolved file, and the hub's folder may be behind a link.
  const names = [file, fs.realpathSync(file)]
  const pids = () => new Promise<number[]>((resolve) => execFile('ps', ['-axww', '-o', 'pid=,args='], { maxBuffer: 1 << 26 }, (_, out) =>
    resolve(String(out).split('\n').flatMap((line) => { const [, pid, args] = /^\s*(\d+) (.*)$/.exec(line) ?? []; return names.some((name) => args?.startsWith(`${name} serve`)) ? [Number(pid)] : [] }))))
  for (let i = 0; i < 25; i++) {
    const left = await pids()
    if (!left.length) return
    if (i % 10 === 0) for (const pid of left) try { process.kill(pid) } catch {}
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
}

/** Stops the hub in this folder and its agents, services included; `vocorum setup` starts them again. */
export async function stopAll(config: HubConfig | null, paths: HubPaths, repo: string) {
  await uninstall(config, paths, { execute: true, deleteData: false, repo, stopOnly: true })
}

/** Stops the agents of the hub in this folder: the hub is on another computer now, and here it is only read (moved.ts). */
export async function stopAgents(config: HubConfig | null, paths: HubPaths, repo: string) {
  await uninstall(config, paths, { execute: true, deleteData: false, repo, stopOnly: true, hubStays: true })
}

// What uninstall removes, in order. Data, and what the install script fetched, only with deleteData.
export async function uninstall(config: HubConfig | null, paths: HubPaths, { execute, deleteData, repo, stopOnly = false, hubStays = false }: { execute: boolean; deleteData: boolean; repo: string; /** The vocorum command and Talk's folder stay. */ stopOnly?: boolean; hubStays?: boolean }) {
  const { backgroundPid, lingerMark, serviceName, launchdFile, launchdLabel, taskName, taskState, removeTask, readEnv, stopAgent, cmdPath, deleteLater, inUserPath, WINDOWS } = await import('./platform.ts')
  const { adminPaths } = await import('./admin.ts')
  const { execFile } = await import('node:child_process')
  const run = (cmd: string, args: string[]) => new Promise<void>((resolve) => execFile(cmd, args, { windowsHide: true }, () => resolve()))
  const { endJobs, updating, workingJobs } = await import('./background-jobs.ts')
  // It starts the hub again when it is done, from files it is about to change.
  if (execute && updating(paths)) throw new Error('Vocorum is being updated. Try again when that is done.')
  const steps: Array<{ step: string; detail: string; done: boolean }> = []
  const step = async (s: string, detail: string, action: () => Promise<void> | void) => {
    if (execute) await action()
    steps.push({ step: s, detail, done: execute })
  }
  // First what sets something up: it would start what is stopped below. Its own list of agents is read after that.
  const working = hubStays ? [] : await workingJobs(paths)
  if (working.length) await step('process', `stop what works in the background (${working.join(', ')})`, () => endJobs(paths))
  const { noMoreBeside } = await import('./memory-short.ts')
  const hubUnit = serviceName(paths)
  const units = [hubUnit, hubUnit === 'vocorum' ? 'kimaki-hub' : `kimaki-${hubUnit}`, `kimaki-${hubUnit}-admin`.replace('kimaki-vocorum-admin', 'kimaki-admin')]
  if (!stopOnly) units.push(`${hubUnit}-awake`)
  if (hubStays) units.splice(0, 1, `${units[1]!.replace(/^kimaki-hub$/, 'kimaki')}-discord`)
  const admin = adminPaths(paths)
  const lockPort = (env?: string) => Number(env && fs.existsSync(env) ? readEnv(env)['KIMAKI_LOCK_PORT'] : 0) || 0
  const envs = fs.existsSync(paths.root) ? fs.readdirSync(paths.root).filter((f) => f.endsWith('.env')).map((f) => path.join(paths.root, f)) : []
  const agents = [
    { what: 'Kimaki', name: units[1]!, pid: path.join(paths.root, 'kimaki.pid'), port: lockPort(envs.find((f) => f !== admin.envFile && lockPort(f))) },
    { what: 'the admin agent', name: units[2]!, pid: admin.pid, port: lockPort(admin.envFile) },
  ]
  // Services: the agents first, then the hub.
  const { discordPeer } = await import('./discord/side.ts')
  // His own Kimaki starts again once nothing here can take its OpenCode away.
  let startHis: (() => Promise<void>) | undefined
  const moved = discordPeer(paths) !== null && !hubStays
  if (moved) await step('discord', 'stop answering on Discord', async () => void (await (await import('./discord/theirs.ts')).disconnectDiscord(paths, { agent: false, later: (start) => { startHis = start } })))
  if (fs.existsSync(path.join(paths.root, 'talk'))) {
    const { talkPaths, talkRemove, talkStop } = await import('./talk-setup.ts')
    await step('talk', `stop talking to threads and delete ${talkPaths(paths).root}`, async () => void (await (stopOnly ? talkStop(paths) : talkRemove(config, paths))))
  }
  const notes = path.join(paths.root, 'voice-notes')
  if (fs.existsSync(notes) && !stopOnly) await step('voice-notes', `delete ${notes}`, async () => void (await import('./voice-note-setup.ts')).removeRecogniser(paths))
  for (const unit of [...units].reverse()) {
    if (process.platform === 'linux') {
      const file = path.join(os.homedir(), `.config/systemd/user/${unit}.service`)
      if (fs.existsSync(file)) await step('service', `stop and remove ${file}`, async () => {
        await run('systemctl', ['--user', 'disable', '--now', unit])
        fs.rmSync(file)
        noMoreBeside(unit)
        await run('systemctl', ['--user', 'daemon-reload'])
        if (unit === hubUnit && !stopOnly && fs.existsSync(lingerMark(paths))) {
          // Another service of this account, a second hub or one of his own, may count on it by now.
          const wants = path.join(path.dirname(file), 'default.target.wants')
          if (!(fs.existsSync(wants) && fs.readdirSync(wants).length)) await run('loginctl', ['disable-linger'])
          fs.rmSync(lingerMark(paths), { force: true })
        }
      })
    } else if (process.platform === 'darwin') {
      const file = launchdFile(unit)
      if (fs.existsSync(file)) await step('service', `stop and remove ${file}`, async () => {
        await run('launchctl', ['bootout', `gui/${process.getuid?.()}/${launchdLabel(unit)}`])
        fs.rmSync(file)
      })
    } else if (WINDOWS && (await taskState(unit)) !== null) await step('service', `stop and remove the scheduled task ${taskName(unit)}`, async () => {
      // Ending a task leaves the program it started: an agent is found by its port too.
      const agent = agents.find((a) => a.name === unit)
      if (agent) await stopAgent(agent)
      else await run('schtasks', ['/End', '/TN', taskName(unit)])
      await removeTask(unit)
    })
  }
  // Processes started without a service.
  for (const agent of agents) {
    const pid = runningPid(agent.pid)
    if (pid) await step('process', `stop ${agent.what} (pid ${pid})`, () => stopAgent(agent))
  }
  // OpenCode runs on by itself: the hub's own one, where its agent was given that one.
  const { ownOpencode, ownPrograms } = await import('./kimaki-setup.ts')
  const opencode = ownOpencode(paths)
  const kept = path.join(process.env['XDG_DATA_HOME'] || path.join(os.homedir(), '.local/share'), 'opencode'), hisOpencode = !stopOnly && opencode && fs.existsSync(kept) ? kept : null
  const copies = WINDOWS && opencode ? copiesOf(opencode, path.join(os.homedir(), '.cache/opencode')) : []
  if (opencode && envs.some((f) => readEnv(f)['OPENCODE_PATH'] === opencode)) await step('process', 'stop OpenCode', async () => {
    await run(opencode, ['service', 'stop'])
    if (!WINDOWS) await endServer(opencode)
  })
  const plugins = stopOnly ? [] : pluginsFor(ownPrograms(paths))
  for (const dir of plugins) await step('plugin', `remove ${dir}`, () => fs.rmSync(dir, { recursive: true, force: true }))
  if (hubStays) {
    if (discordPeer(paths)) await (await import('./discord/theirs.ts')).stopDiscordSide(paths)
    return { steps, by_hand: [] }
  }
  if (moved) await step('discord', 'start your own Kimaki on Discord again, as it was', async () => startHis?.())
  const pids: Array<[string, number | null]> = [['hub', backgroundPid(paths)]]
  // A hub started by hand has the folder too (folder-owner.ts), also while it starts with its port closed.
  const owner = folderOwner(paths)
  if (owner?.what === 'hub' && !owner.self && !pids.some(([, pid]) => pid === owner.pid)) pids.push(['hub', owner.pid])
  for (const [what, pid] of pids) if (pid) await step('process', `stop the ${what} (pid ${pid})`, () => {
    try {
      process.kill(pid)
    } catch {}
  })
  if (WINDOWS && config) {
    const { pidOnPort } = await import('./platform.ts')
    const pid = await pidOnPort(config.port)
    if (pid) await step('process', `stop the hub (pid ${pid})`, () => run('taskkill', ['/PID', String(pid), '/T', '/F']))
  }
  if (execute) {
    await ended(paths)
    // While it ran it may have gone on with one that was ended (goes-on.ts).
    await endJobs(paths)
  }
  // The vocorum command, when it is the one setup made for this checkout.
  // The command only ever belongs to the usual hub (~/.vocorum).
  const usual = !stopOnly && path.resolve(paths.root) === path.join(os.homedir(), '.vocorum')
  const link = path.join(os.homedir(), '.local/bin/vocorum')
  const shim = path.join(process.env['LOCALAPPDATA'] ?? '', 'Microsoft', 'WindowsApps', 'vocorum.cmd')
  const cli = path.join(repo, 'bin/vocorum.js')
  // The file setup writes today, or the symlink it used to make.
  const ours = () => fs.lstatSync(link).isSymbolicLink() ? fs.readlinkSync(link) === cli : fs.readFileSync(link, 'utf8').includes('# Written by vocorum setup.') && fs.readFileSync(link, 'utf8').includes(cli)
  if (usual && fs.lstatSync(link, { throwIfNoEntry: false }) && ours()) await step('command', `remove ${link}`, () => fs.rmSync(link))
  // Windows deletes no program that runs, and these run now: a helper takes them once this command has ended.
  const later: string[] = []
  if (usual && WINDOWS && fs.existsSync(shim) && [repo, cmdPath(repo)].some((at) => fs.readFileSync(shim, 'utf8').includes(at))) await step('command', `remove ${shim}`, () => void later.push(shim))
  if (deleteData && !WINDOWS) {
    const { roomsFolder, Room } = await import('./room/room.ts'), rooms = roomsFolder(paths.root)
    if (fs.readdirSync(rooms).length) await step('rooms', `delete ${rooms} (what agents of friends worked on)`, () => Room.remove(rooms))
    else fs.rmdirSync(rooms)
    // Not where he was only shown what would go: they are found by it later.
    if (!fs.existsSync(rooms)) for (const note of ['of', 'gone']) fs.rmSync(`${rooms}.${note}`, { force: true })
  }
  if (deleteData && fs.existsSync(paths.root)) await step('data', `delete ${paths.root} (${fs.existsSync(path.join(paths.root, 'joined.json')) ? 'the agent and its key' : 'messages, files, keys, backups in it'})`, async () => {
    await ended(paths)
    const left = folderOwner(paths)
    if (left) throw new Error(`A ${left.what === 'hub' ? 'hub' : 'restore'} is still running from ${paths.root} (pid ${left.pid}), so its data was not deleted. Stop it, then run this again.`)
    fs.rmSync(paths.root, { recursive: true, force: true, maxRetries: 10 })
  })
  else if (fs.existsSync(paths.root)) steps.push({ step: 'data', detail: `kept: ${paths.root} (delete it with --delete-data, or by hand)`, done: false })
  // What the install script fetched goes with the data; without it, running it again finds all there.
  const ownGit = WINDOWS ? path.join(process.env['LOCALAPPDATA'] ?? '', 'vocorum-git') : path.join(os.homedir(), '.vocorum-git')
  const fetched = [/^(.*[\\/]\.?vocorum-node)[\\/]/.exec(process.execPath)?.[1], ownGit].filter((dir): dir is string => dir !== undefined && fs.existsSync(dir))
  const all = deleteData && usual
  const gone = (dir: string) => (WINDOWS ? void later.push(dir) : fs.rmSync(dir, { recursive: true, force: true }))
  const code = all && (await onlyACopy(repo))
  // OpenCode on Windows runs its service from a copy of itself (260 MB), which nobody deletes. Ours are as large as the hub's own.
  if (all && copies.length) await step('programs', `delete ${copies.length === 1 ? copies[0] : `${copies.length} copies of OpenCode in ${path.dirname(copies[0]!)}`}`, () => void later.push(...copies))
  if (all) for (const dir of fetched) await step('programs', `delete ${dir} (from the install script)`, () => gone(dir))
  if (code) await step('code', `delete ${repo}`, () => gone(repo))
  if (later.length) deleteLater(later)
  return {
    steps,
    by_hand: [
      ...(config && deviceListener(config) ? [`Your devices: remove the hub's certificate (iPhone and iPad: Settings, General, VPN & Device Management; Mac: Keychain Access, System; Android: Settings, Security, Encryption & credentials, User credentials; Windows: certmgr.msc, Trusted Root Certification Authorities) and its passkey (in your password manager, under ${config?.privateListener?.names[0] ?? 'the hub name'}). Uninstall the Vocorum app where you installed it.`, 'Tailscale: revoke any machine shares you made for friends.'] : []),
      ...asideOf(paths).map((dir) => `The hub that a restore moved aside: delete ${dir}. It holds messages and keys too.`),
      ...(code ? [] : [`This code: delete ${repo} when you no longer need it.`]),
      // The install script's own Node.js (scripts/install.sh, install.ps1), when this hub runs on it.
      ...(!all && /[\\/]\.?vocorum-node[\\/]/.test(process.execPath) ? [`Node.js from the install script: delete ${path.dirname(process.execPath).replace(/[\\/]bin$/, '')} too.`] : []),
      ...(!all && WINDOWS && fs.existsSync(ownGit) ? [`Git from the install script: delete ${ownGit} too.`] : []),
      // An install script before 24 December 2026 put it there.
      ...((await inUserPath('vocorum-git')) ? [`Your PATH still names ${path.join(ownGit, 'cmd')}: take it out under Settings, System, About, Advanced system settings, Environment Variables.`] : []),
      // Nobody can tell from outside whether he uses OpenCode himself.
      ...(hisOpencode ? [`OpenCode, which ran your agent, keeps its chats and sign-ins: delete ${hisOpencode} unless you use OpenCode yourself.`] : []),
      // Another Kimaki has its plugin in the same place, and writes it at its start.
      `Kimaki on Discord keeps its own data in ~/.kimaki; it is not part of the hub.${!moved && plugins.some((dir) => path.basename(dir) !== 'vocorum-kimaki') ? ' If you use it, restart it: it shared its OpenCode plugin with your agent.' : ''}`,
    ],
  }
}
