// The name of an app download on the setup page and in Add a device (one rule for both): a
// universal Mac file is just "Mac"; a file for one chip says which.
import { expect, test } from 'vitest'
import { downloadLabel } from '../src/app-download-label.ts'

test('a universal Mac file is just Mac; one for a chip, Windows and Linux say what they are', () => {
  expect(downloadLabel('darwin-universal')).toBe('Mac')
  expect(downloadLabel('darwin-aarch64')).toBe('Mac, Apple Silicon')
  expect(downloadLabel('darwin-x86_64')).toBe('Mac, Intel')
  // The hub's own list files the universal app under darwin-aarch64: its name says what it is.
  expect(downloadLabel('darwin-aarch64', 'Vocorum_0.2.92_universal.dmg')).toBe('Mac')
  expect(downloadLabel('darwin-aarch64', 'Vocorum_0.2.91_aarch64.dmg')).toBe('Mac, Apple Silicon')
  expect(downloadLabel('windows-x86_64')).toBe('Windows')
  expect(downloadLabel('linux-x86_64-appimage')).toBe('Linux, AppImage')
  expect(downloadLabel('linux-x86_64-deb')).toBe('Linux, .deb')
})
