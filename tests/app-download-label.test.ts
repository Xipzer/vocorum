// The name of an app download on the setup page and in Add a device (one rule for both): a
// universal Mac file is just "Mac"; a file for one chip says which.
import { expect, test } from 'vitest'
import { downloadLabel } from '../src/app-download-label.ts'

test('a universal Mac file is just Mac; one for a chip, Windows and Linux say what they are', () => {
  expect(downloadLabel('darwin-universal')).toBe('Mac')
  expect(downloadLabel('darwin-aarch64')).toBe('Mac, Apple Silicon')
  expect(downloadLabel('darwin-x86_64')).toBe('Mac, Intel')
  expect(downloadLabel('windows-x86_64')).toBe('Windows')
  expect(downloadLabel('linux-x86_64-appimage')).toBe('Linux, AppImage')
  expect(downloadLabel('linux-x86_64-deb')).toBe('Linux, .deb')
})
