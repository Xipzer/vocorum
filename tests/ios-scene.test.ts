// An iPhone or iPad app that declares no scene makes its window before there is one, and a trackpad's strokes then
// arrive turned by 90 degrees on an iPad held sideways: no list moved (20 to 23 Dec). Seen only with a real stroke in a
// turned Simulator, so what makes it right is held here.
import fs from 'node:fs'
import { expect, test } from 'vitest'

test('the iPhone and iPad app declares its one scene', () => {
  const plist = fs.readFileSync(new URL('../apps/desktop/src-tauri/Info.ios.plist', import.meta.url), 'utf8').replace(/<!--[\s\S]*?-->/g, '').replace(/\s+/g, '')
  expect(plist).toContain('<key>UIApplicationSceneManifest</key><dict><key>UIApplicationSupportsMultipleScenes</key><false/><key>UISceneConfigurations</key><dict/></dict>')
})
