// A hand for a Simulator (ios-hand/Hand.swift): it does what a file in `HAND`/asks is named after, once "ready" is there, and
// is gone with the folder. `sh` runs a script on the Mac with the Simulator's `udid`.
import { execFileSync } from 'node:child_process'
import path from 'node:path'

export const HAND = '/tmp/vocorum-ios-hand'

export function startHand(sh: (script: string) => string, mac: string) {
  execFileSync('ssh', [mac, `rm -rf ${HAND}; mkdir -p ${HAND}/asks; tar -xf - -C ${HAND}`], { input: execFileSync('tar', ['-cf', '-', '-C', path.join(import.meta.dirname, 'ios-hand'), '.']) })
  sh(`export PATH=/opt/homebrew/bin:$PATH; cd ${HAND}; xcodegen generate -q </dev/null
    /usr/bin/lockf -k "$HOME/vocorum-staging.noindex/heavy.lock" xcodebuild build-for-testing -project Hand.xcodeproj -scheme Hand -destination 'generic/platform=iOS Simulator' -derivedDataPath dd CODE_SIGNING_ALLOWED=NO </dev/null >build.log 2>&1 || { grep error: build.log | head -5 >&2; exit 1; }
    TEST_RUNNER_HAND=${HAND}/asks xcodebuild test-without-building -project Hand.xcodeproj -scheme Hand -destination "id=$udid" -derivedDataPath dd </dev/null >test.log 2>&1 &`)
}
