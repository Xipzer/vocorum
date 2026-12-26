import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, test } from 'vitest'

const app = fileURLToPath(new URL('../apps/desktop/src-tauri/', import.meta.url))
let dir = ''
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

// The two steps that change the Xcode project, with a stand-in for xcodegen: a project here is the words it was made from.
function project(steps: string[][]) {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ios-project-'))
  const gen = path.join(dir, 'gen/apple')
  fs.mkdirSync(path.join(gen, 'Assets.xcassets'), { recursive: true })
  fs.mkdirSync(path.join(gen, 'app.xcodeproj'))
  fs.mkdirSync(path.join(dir, 'bin'))
  fs.cpSync(path.join(app, 'icons/ios'), path.join(dir, 'icons/ios'), { recursive: true })
  fs.copyFileSync(path.join(app, 'Info.ios.plist'), path.join(dir, 'Info.ios.plist'))
  fs.writeFileSync(path.join(gen, 'project.yml'), 'targets:\n  vocorum-app_iOS:\n    sources:\n      - path: Assets.xcassets\n    settings:\n      base:\n        ENABLE_BITCODE: false\n')
  fs.writeFileSync(path.join(dir, 'bin/xcodegen'), '#!/bin/bash\nspec=project.yml\nwhile [ $# -gt 0 ]; do [ "$1" != --spec ] || spec=$2; shift; done\n{ cat "$spec"; ! grep -q \'"project.yml"\' "$spec" || cat project.yml; } > app.xcodeproj/project.pbxproj\n', { mode: 0o755 })
  for (const [run, ...words] of steps) execFileSync(run!, words, { cwd: dir, env: { ...process.env, PATH: `${path.join(dir, 'bin')}:${process.env.PATH}` } })
  return fs.readFileSync(path.join(gen, 'app.xcodeproj/project.pbxproj'), 'utf8')
}
const alerts = ['python3', path.join(app, 'alerts/ios/project.py'), '1.2.3', '1.2.3.4'], icons = ['bash', path.join(app, 'ios-icons.sh'), 'install']

test.skipIf(process.platform === 'win32')('an iPhone project keeps the alert extension and the icons, whichever step comes last', () => {
  for (const steps of [[alerts, icons], [icons, alerts]]) {
    const made = project(steps)
    for (const part of ['VocorumAlerts', 'aps-environment', 'keychain-access-groups', 'ASSETCATALOG_COMPILER_INCLUDE_ALL_APPICON_ASSETS']) expect(made).toContain(part)
    fs.rmSync(dir, { recursive: true, force: true })
  }
  expect(project([icons])).not.toContain('VocorumAlerts')
})
