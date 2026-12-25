# One agent asks another

`kimaki send --thread L` in thread S lays its words down in L, on any of the owner's computers, like any message (`answer: false` below).
L's agent answers with a `kimaki send` of its own. Nothing is kept of either.

What follows is for a friend's thread (`passes.md`), whose agent has no `kimaki send` to here, and for a Kimaki from before that:
there `kimaki send --thread L --answer` puts a question to the agent of thread L, on any of the owner's computers. The answer
comes back into S by itself. The hub keeps the one state of each question; both computers and the app only report to it.

```
waits ──▶ answering ──▶ answered
  │           ├───────▶ failed
  └───────────┴───────▶ stopped
```

The first of the three ends that arrives stays. Whatever comes later gets 409 and changes nothing. `answering` has two marks:
`for_person`, the asked agent waits for its person, and `asleep_until`.

## For a computer's bot

With the machine's hub bot credential. A bot that takes questions says `questions-v1` in its hello, a hub that keeps them in its answer.

| Request | |
|---|---|
| `POST /hub/questions {key, from, to, text}` | `{id, state, computer, online, round, message}`. The same `key` from the same computer gives the same question. 404 for every no about rights, before anything else is said. Then 409 with a `reason`: `own-thread`, `no-agent`, `cannot-take` (that Kimaki needs an update, or has a bot user of its own), `too-many` (10 open for each thread), `rounds` |
| the same with `answer: false`, and `session` of the asking agent | to a friend's thread it is a question, as above. To any other only the message in L: `{message, computer, online}`. A friend's thread takes no `fyi`. With `fyi: true` it starts no run there: it is laid down for the next one. How it stands: `GET /hub/relays/{message}` (`delivery.md`) |
| `POST /hub/questions/may {from, to}` | both threads are this computer's own, so its bot writes there itself: `{}` when its agent may, else 404 with why. By rules 1 to 4 below, or as an answer; asked for every send of an agent when the hub says `agent-sends-v1`. A thread this hub does not have, and a computer that is not trusted in full, are not judged |
| `POST /hub/questions/{id}/state` | the asked computer alone: `{state: 'answering', for_person?, asleep_until?}`, `{state: 'answered', text}`, `{state: 'failed', reason}` with `person`, `halted`, `replaced`, `error`, `restart`, `refused` or `empty`. 409 when it is over: then its run is to be stopped |
| `POST /hub/questions/{id}/stop` | the asking computer alone takes it back; answers with the state it has now |
| `GET /hub/questions` | `{owes, asked}`: what this computer still has open, asked for at every hello. `taken`: its bot said that it starts it |

The hub writes two envelopes, as its shared bot user, owed and answered like any message from another computer (`delivery.md`):

- in L the question, with `options: {question: id, asker: {thread, name, computer}}`;
- in S how it ended, with `options: {answers: {id, thread, state, reason?, again?}, quiet?}`. `quiet`: it starts no run. `again`: the
  person took over there the time before too. One that is asleep for more than an hour is told once in the same way, with `state: 'answering'`.

`QUESTION_STOP {id}` goes to the asked bot when a question is taken back. One that was away sees at its hello that it is no longer owed.

A question nobody took ends after a day (`expired`), any other after a week. A deleted thread ends what is asked there (`gone`). An end
that a stop of the hub cut off is written into S within a minute of its next start.

## Who may ask

`ThreadReading` (`thread-reading.md`) decides, by the same function as for reading. All of it has to hold:

1. S may read L: the answer comes into S. Asked again when the answer is there; if not any more, S hears that it is over, without the
   text and without a name (`unshown`). Only the 24 hours of a pointing count from the question, so a long run keeps its answer.
2. The question is an order to L's agent. Everybody who writes in S may give it orders, or somebody who may named L in S and nobody
   who may not has written there since. The same for a message without an answer.
3. L shows the question. When somebody reads L who may not read S, the first try is refused (409) before a word is there: the agent
   hears who they are, leaves out what is private, and sends again. Said once a day for two threads, again when somebody is added, and
   not when somebody who may give orders there named L in S. `itself: true` in the call: the bot sends it by itself, so its agent hears no
   refusal, and it does not count as told.
4. Who wrote in S counts in L as having written when the question is laid down there, and the other way round with the answer
   (`thread_behind`). Else somebody in S could have L's agent read a third thread for him.

Without `answer` L answers by a message of its own. Whoever was written to in the last week may do that as long as S may read L, by rule 1
(`mayAnswer`): what holds the other way round does not matter to an answer. Three times for one message, as whoever gives orders in L may have none to give in S;
and an answer is no asking that could be answered in turn.

Between two threads of one computer the second rule leaves out who writes in S and whose words its agent never gets.

A friend's question ends with the run that answers it. If the asked agent wrote to a third one meanwhile and ended its turn, the friend
gets what it said until then.

Six rounds between the same two threads, both ways, then neither asks the other and one line in both says so. A person who may read both
and writes in one of them sets it to 0.

Keys in question and answer are covered. 20,000 characters each, no files.

## For the app

`liaison-v1` in the features of `/client/state`.

- `GET /client/channels/{thread}/questions`: `{questions}`, open ones first, 50 at most: `id`, `direction` (`asks`, `is_asked`), `other`
  (`{id, name, computer}`, null for whoever may not see that thread), `text`, `state`, `for_person`, `asleep_until`, `asked_at`, `ended_at`,
  `round`, `reason`.
- `THREAD_QUESTIONS {thread}`: they changed; read them again.
- `POST /client/questions/{id}/stop`: whoever may write in S or L. The agent that asked hears it in one quiet line.
