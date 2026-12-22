#!/usr/bin/env node
// A stand-in for `systemctl --user` in tests: units live in $FAKE_SYSTEMCTL_STATE (JSON).
import fs from 'node:fs'
const file = process.env.FAKE_SYSTEMCTL_STATE
const state = JSON.parse(fs.readFileSync(file, 'utf8'))
const args = process.argv.slice(2).filter((a) => a !== '--user' && a !== '--no-pager' && a !== '--all')
const [cmd, ...rest] = args
const save = () => fs.writeFileSync(file, JSON.stringify(state))
if (cmd === '--version') console.log('systemd 255 (fake)')
else if (cmd === 'list-units') console.log(JSON.stringify(state.units.map((u) => ({ unit: u.Id, load: 'loaded', active: u.ActiveState, sub: u.SubState, description: u.Description }))))
// FAKE_SYSTEMCTL_SLOW=<file>: list-timers (a poll's last step) writes the file, then takes 3 s.
else if (cmd === 'list-timers' && process.env.FAKE_SYSTEMCTL_SLOW) { fs.writeFileSync(process.env.FAKE_SYSTEMCTL_SLOW, ''); setTimeout(() => console.log('[]'), 3000) }
else if (cmd === 'list-timers') console.log(JSON.stringify(state.units.filter((u) => u.Id.endsWith('.timer')).map((u) => ({ unit: u.Id, next: u.next ?? null, activates: u.Triggers }))))
else if (cmd === 'show') console.log(state.units.filter((u) => rest.includes(u.Id)).map((u) => Object.entries(u).filter(([k]) => k !== 'next').map(([k, v]) => `${k}=${v}`).join('\n')).join('\n\n'))
// reset-failed: a one-off (its file is in the transient folder) goes from the list, as systemd unloads it.
else if (cmd === 'reset-failed') {
  const u = state.units.find((x) => x.Id === rest[0])
  if (!u) process.exit(5)
  if (u.FragmentPath?.includes('/transient/')) state.units = state.units.filter((x) => x !== u)
  else Object.assign(u, { ActiveState: 'inactive', SubState: 'dead' })
  save()
} else if (['start', 'stop', 'restart'].includes(cmd)) {
  const u = state.units.find((x) => x.Id === rest[0])
  if (!u) process.exit(5)
  Object.assign(u, cmd === 'stop' ? { ActiveState: 'inactive', SubState: 'dead', MainPID: 0, InactiveEnterTimestamp: new Date().toISOString() } : { ActiveState: 'active', SubState: 'running', MainPID: 4242 + Math.floor(Math.random() * 100), ActiveEnterTimestamp: new Date(Date.now() + 1000).toISOString() })
  save()
// As journalctl -u <unit> _SYSTEMD_INVOCATION_ID=<id>: that run's log from state.journal[<id>].
// With -n: the unit's newest rows, as journalctl -o json prints them, from state.log[<unit>].
} else if (cmd === '-u' && rest.includes('-n')) console.log((state.log?.[rest[0]] ?? []).slice(-Number(rest[rest.indexOf('-n') + 1])).map((row) => JSON.stringify(row)).join('\n'))
else if (cmd === '-u') console.log(state.journal?.[rest.find((a) => a.startsWith('_SYSTEMD_INVOCATION_ID='))?.slice(23)] ?? '')
else process.exit(1)
