import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, test } from 'vitest'

const app = fileURLToPath(new URL('../apps/desktop/src-tauri/', import.meta.url)), page = fileURLToPath(new URL('../web/index.html', import.meta.url))
const SYSTEM = '<color key="backgroundColor" systemColor="systemBackgroundColor"/>'
let root = '', dir = ''
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

// The two steps that change the Xcode project, with a stand-in for xcodegen: a project here is the words it was made from.
function project(steps: string[][], launch = `<view key="view">${SYSTEM}</view>`) {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ios-project-'))
  dir = path.join(root, 'apps/desktop/src-tauri')
  const gen = path.join(dir, 'gen/apple')
  fs.mkdirSync(path.join(gen, 'Assets.xcassets'), { recursive: true })
  fs.mkdirSync(path.join(gen, 'app.xcodeproj'))
  fs.mkdirSync(path.join(dir, 'bin'))
  fs.mkdirSync(path.join(root, 'web'))
  fs.copyFileSync(page, path.join(root, 'web/index.html'))
  fs.writeFileSync(path.join(gen, 'LaunchScreen.storyboard'), launch)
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
    fs.rmSync(root, { recursive: true, force: true })
  }
  expect(project([icons])).not.toContain('VocorumAlerts')
})

test.skipIf(process.platform === 'win32')("an iPhone opens on the page's first colour, not on the system's, which is white on a light one", () => {
  const ground = /name="theme-color" content="#([0-9a-f]{6})"/i.exec(fs.readFileSync(page, 'utf8'))![1]!
  for (const steps of [[icons], [icons, icons], [alerts, icons]]) {
    project(steps)
    const made = fs.readFileSync(path.join(dir, 'gen/apple/LaunchScreen.storyboard'), 'utf8')
    const color = /^<view key="view"><color key="backgroundColor" red="([\d.]+)" green="([\d.]+)" blue="([\d.]+)" alpha="1" colorSpace="custom" customColorSpace="sRGB"\/><\/view>$/.exec(made)
    expect(color?.slice(1).map((part) => Math.round(Number(part) * 255).toString(16).padStart(2, '0')).join(''), made).toBe(ground.toLowerCase())
    fs.rmSync(root, { recursive: true, force: true })
  }
  // One that Tauri makes in another way stops the build.
  for (const other of ['<view key="view"/>', `<view>${SYSTEM}</view><view>${SYSTEM}</view>`, SYSTEM.replace('systemBackgroundColor', 'labelColor')]) {
    expect(() => project([icons], other)).toThrow()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test("the web view starts on the app's ground on every system, an iPhone among them", () => {
  const lib = fs.readFileSync(path.join(app, 'src/lib.rs'), 'utf8').split('\n')
  const at = lib.findIndex((line) => line.includes('.background_color(tauri::window::Color(ground::GROUND[0]'))
  const start = lib.slice(0, at).findLastIndex((line) => /^  let builder = /.test(line))
  expect(at).toBeGreaterThan(0)
  expect(lib[start - 1]).not.toMatch(/#\[cfg/)
})
