# Services: who set one up

The hub owner's Services drawer lists the user services (`systemctl --user` units) on the hub's
machine. With a thread open it offers **This thread**; on a page that belongs to an agent (a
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
