# Services

The hub owner's Services list has the user services (`systemctl --user` units) on the hub's machine
that agents started. Source: `src/services.ts` (hub), `web/src/Services.tsx` (app).

- What is broken stands first, with the reason of its last failed run and what can be done beside
  it: Restart or Run now, and **Ask agent**, a filled-in message to the thread that looks after it.
- The rest is folded by project (the project of the newest thread that worked on it), with the
  memory each holds. With twelve or fewer services the projects start open.
- A search finds a service by its name, description, project or agent; `failed`, `scheduled`,
  `stopped` and `by agents` are counts and filters in one.
- A row's actions come with the pointer or the keyboard, or by holding it on a phone. An action asks
  first; the service's page then says what it did, by systemd's own times.
- **Stop** is not offered for the hub's own unit, a Kimaki bot or OpenCode, and the hub refuses it: from the app they could
  not be started again. They can be restarted.
- **Clear** (`systemctl --user reset-failed`) takes the mark off a unit that failed. It is refused for
  any other, and it starts and stops nothing.

- A service that runs `ssh` and nothing else is a link to another computer. While that computer does not answer it **waits
  for** it (`awaits`, with `status: "waiting"`): it is no failure, its tries are no crashes, and it is not in the red count.
  When the computer answers again a hub that is itself a service of this login has the link tried at once, so its unit may try more and more seldom by itself
  (`RestartSteps=6`, `RestartMaxDelaySec=5min`). A computer that is on and refuses the link is a failure as before. Source:
  `src/service-links.ts`.
- What runs on the owner's other machines comes after it, as each machine's own bot says it, to look at only. One that is
  offline is named with that word.
- **Log**, on a service's page, shows the newest 300 lines of its own log (a timer's: of what it runs), as Kimaki's log is
  shown in Machines. `GET /client/services/<unit>/log` gives `{lines: [{at, level, text}]}`, to the hub's owner and only
  for a listed unit. Keys, tokens, passwords and key blocks of the known kinds are hidden on the hub first
  (`src/service-log.ts`); a secret of no known kind is shown as the program printed it.

`GET /client/services` gives `project` and `memory` with each service and `host` (the machine's name
and its memory); `GET /client/services/<unit>/events` gives its history and what it takes now
(`usage`: memory, and processor time as a share of one core). Memory moves with every look: a service
is sent to open apps again for it only once it is a tenth, and 16 MB, off what they have.

## Started by agents

What agents' commands left running for ten minutes or more without being a service: a preview server, a watcher, a
download (`src/started-programs.ts`). `GET /client/services/programs` gives `{programs: [{id, name, thread, age, memory,
port, stops}]}`. `POST /client/services/programs/stop {ids}` ends them, for the hub's owner: the processes of that one
command are asked to end, and after five seconds ended. It answers with a result for each (`stopped`, `gone`, `left`,
`refused`) and the list as it is then. `stops` is false, and a stop refused, when the hub, a Kimaki bot or OpenCode is part
of what the command started. The app names the program and the thread it came from before it asks for it.

## Who set one up

 With a thread open it offers **This thread**; on a page that belongs to an agent (a
machine's direct messages, or an edition's page that names its agent) it offers **This agent**,
when that agent owns at least one service. Source: `src/services.ts`.

## How the hub knows a service's agent

Each service in `GET /client/services` carries `threads` and `agents` (machine names, or an agent's
own name it gave with the call below). The hub
fills `agents` from:

- a message that ran `systemctl --user`, `systemd-run --user` or wrote `~/.config/systemd/user/`:
  the machine of the bot that wrote it, and the machine of the session thread it was in;
- a Kimaki transcript of a session that ran such a command: that session's machine;
- what a machine said itself, with the call below.

A unit someone set up by hand, with none of these, has no agent and shows only under **All**.

The hub does not read every message to find the first kind. It keeps an index of the messages
whose text may name a unit (`src/message-units.ts`, in the database that holds the messages and
kept by it on every write, edit and delete), and reads only those: the five newest threads of each
unit, as before. A unit's history keeps its newest 200 events, which is what its page shows.

## Saying so (a machine's hub bot)

An agent that starts a unit with no chat line or transcript to show it (a voice agent, a script, a
supervisor) records it once, after starting it:

```http
POST /hub/services/started-by
Authorization: Bot <the machine's hub bot credential>

{"unit": "price-feed.service", "agent": "voice"}
```

- `unit`: the unit's name, `.service` or `.timer`; a bare name is taken as `<name>.service`.
  Letters, digits and `@ . _ : -` only, up to 256 characters; anything else is refused with 400.
- `agent` (optional): the agent that started it, when that is not the machine itself: an agent
  that runs on the calling machine, such as a voice assistant. Letters, digits, `-` and `_`, up to
  64; kept in lower case. Without it, the owner is the calling bot's machine.
- The call goes with the calling machine's own token; the hub keeps which machine said so.
- The unit must be on the hub's list already (started, or its unit file written): 404 otherwise.
  Say it once the unit exists.
- Kept across restarts until the unit leaves the list. Saying it again only refreshes it; several
  agents may own one unit.
- Answers `{"unit": "price-feed.service", "agent": "voice", "machine": "<your machine>"}` at once;
  the drawer has it from the hub's next look at its services, within 15 seconds.

An edition's page that belongs to an agent names it with its extension's `useAgent` hook
(`web/src/extensions.tsx`), returning that agent's machine name.
