// A hub on a laptop is gone whenever that sleeps, and with it every chat on the phone. Its owner may have it stay awake
// while it is plugged in: macOS's own caffeinate, as a service beside the hub's, so it holds after a restart of either and
// ends with one press. Never by itself. With the lid shut a Mac sleeps all the same, unless a screen is attached.

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import type { HubPaths } from './config.ts'
import { HttpError } from './auth.ts'
import { launchdFile, launchdLabel, launchdState, loadLaunchd, serviceName, xml } from './platform.ts'
import { writeWhole } from './whole-file.ts'

const run = promisify(execFile)

/** `can`: it can be turned on from here. `on`: it was, and holds while the computer is plugged in. */
export type Awake = { can: boolean; on: boolean }

export const awakeService = (paths: HubPaths) => `${serviceName(paths)}-awake`

export const awakeBody = (service: string) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${xml(launchdLabel(service))}</string>
<key>ProgramArguments</key><array><string>/usr/bin/caffeinate</string><string>-s</string></array>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
</dict></plist>
`

export async function awake(paths: HubPaths, platform = process.platform): Promise<Awake> {
  if (platform !== 'darwin') return { can: false, on: false }
  const service = awakeService(paths)
  return { can: true, on: fs.existsSync(launchdFile(service)) && (await launchdState(service)) !== null }
}

export async function keepAwake(paths: HubPaths, on: boolean, platform = process.platform): Promise<Awake> {
  if (platform !== 'darwin') throw new HttpError(404, 'Not on this computer yet')
  const service = awakeService(paths), file = launchdFile(service)
  if (on) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    writeWhole(file, awakeBody(service))
    try { await loadLaunchd(service, { changed: true }) } catch (error) {
      fs.rmSync(file, { force: true })
      throw error
    }
  } else {
    // The file first: without it nothing starts it again, whatever launchd says now.
    fs.rmSync(file, { force: true })
    await run('launchctl', ['bootout', `gui/${process.getuid?.()}/${launchdLabel(service)}`], { timeout: 15_000 }).catch(() => {})
    if ((await launchdState(service)) !== null) throw new HttpError(500, 'It could not be turned off')
  }
  return awake(paths, platform)
}
