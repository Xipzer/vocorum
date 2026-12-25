# One agent writes to another

`kimaki send --thread L` in thread S lays its words down in L, on any of the owner's computers, like any message. L's agent
answers with a `kimaki send` of its own. Nothing is kept of either.

Only a friend's thread (`passes.md`) is asked a question with a state, as his agent has no `kimaki send` to here. The answer
comes back into S by itself. The first end that arrives stays; whatever comes later changes nothing.

```
answering ──▶ answered | failed | stopped
```

## For a computer's bot

With the machine's hub bot credential. A bot that can answer a friend's question says `questions-v1` in its hello, a hub that carries
messages in its answer.

| Request | |
|---|---|
| `POST /hub/questions {key, from, to, text, answer: false, session?, fyi?, itself?}` | the message in L: `{message, computer, online}`. The same `key` from the same computer again gives the same one. How it stands: `GET /hub/relays/{message}` (`delivery.md`). With `fyi: true` it starts no run there: it is laid down for the next one. 404 for every no about rights, before anything else is said. Then 409 with a `reason`: `own-thread`, `no-agent`, `cannot-take` (that Kimaki needs an update, or has a bot user of its own). Without `answer: false` it is a Kimaki from before 25 December 2026, which would wait for an answer that never comes: `cannot-ask` |
| the same to a friend's thread | a question: `{id, state, message, name}`. It takes no `fyi`. 409 `pass` when the pass cannot take it, `rounds` after six without a person |
| `POST /hub/questions/may {from, to}` | both threads are this computer's own, so its bot writes there itself: `{}` when its agent may, else 404 with why. By rules 1 to 4 below, or as an answer; asked for every send of an agent when the hub says `agent-sends-v1`. A thread this hub does not have, and a computer that is not trusted in full, are not judged |
| `POST /hub/questions/{id}/stop` | the asking computer takes back its question to a friend; answers with the state it has now |
| `GET /hub/questions` | `{owes}`: friends' questions this computer's agents still have to answer, asked for at every hello. `taken`: its bot said that it starts it |
| `POST /hub/questions/{id}/state` | how one of those ended: `{state: 'answered', text}`, or `{state: 'failed', reason}`. `{state: 'answering'}` while its agent is at it. 409 when it is over: then its run is to be stopped |

The hub writes the envelopes as its shared bot user, owed and answered like any message from another computer (`delivery.md`). A friend's
question has `options: {question: id, asker: {name}}`; how the own one ended stands in S with `options: {answers: {id, thread, state, reason?}}`.
`QUESTION_STOP {id}` goes to the asked bot when a friend's question is taken back.

A question a friend never answers ends after a week (`expired`). An end that a stop of the hub cut off is written into S within a
minute of its next start.

## Who may send

`ThreadReading` (`thread-reading.md`) decides, by the same function as for reading. All of it has to hold:

1. S may read L: the answer comes into S.
2. What is sent is an order to L's agent. Everybody who writes in S may give it orders, or somebody who may named L in S and nobody
   who may not has written there since.
3. L shows it. When somebody reads L who may not read S, the first try is refused (409) before a word is there: the agent
   hears who they are, leaves out what is private, and sends again. Said once a day for two threads, again when somebody is added, and
   not when somebody who may give orders there named L in S. `itself: true` in the call: the bot sends it by itself, so its agent hears no
   refusal, and it does not count as told.
4. Who wrote in S counts in L as having written when something from S is laid down there (`thread_behind`). Else somebody in S could have L's agent read a third thread for him.

L answers by a message of its own. Whoever was written to in the last week may do that as long as S may read L, by rule 1
(`mayAnswer`): what holds the other way round does not matter to an answer. Three times for one message, as whoever gives orders in L may have none to give in S;
and an answer is no asking that could be answered in turn.

Between two threads of one computer the second rule leaves out who writes in S and whose words its agent never gets.

A friend's question ends with the run that answers it. If the asked agent wrote to a third one meanwhile and ended its turn, the friend
gets what it said until then.

Six rounds to the same friend's thread without a person in S, then its agent asks no more and one line in S says so. Between the owner's
own agents Kimaki counts them.

Keys are covered. 20,000 characters each, no files.
