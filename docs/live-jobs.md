# Live jobs: a long job's progress with no model turn

A download, a copy or a training run takes hours. To learn how far it is, a person should not have to
ask the agent and pay for a model turn. A script beside the job tells the machine's hub bot how far it
is; the bot tells the hub; the hub sends each change to the windows that show the thread, which draw a
card. No model runs anywhere on that path.

The hub stores jobs, so a hub update loses none. It also decides by itself when a job has stalled: a
dead script or a dead machine cannot say so.

## Hello

`POST /hub/hello {features: [..., "jobs"]}` answers `jobs` among `features` when the hub has these
routes.

## Sending

```http
PUT /hub/jobs/{thread}/{id}
Authorization: Bot <the machine's hub bot credential>
Content-Type: application/json

{
  "label": "Model downloads",
  "state": "running",
  "value": 33.2,
  "max": 304.5,
  "unit": "GB",
  "detail": "8 files",
  "stale_after_s": 120,
  "message_id": "1234567890123456790",
  "at": 1796817000000
}
```

`id` is the job's name in its thread: 1 to 64 of `A-Z a-z 0-9 _ . : -`. The first PUT makes the job;
each later one changes what it carries and keeps the rest. Only the machine whose agent works in the
thread may write its jobs.

| Field | |
|---|---|
| `label` | Text, 1 to 200. Needed for a new job. |
| `state` | `running` (the default), `stalled`, `done` or `failed`. |
| `value`, `max` | Numbers; `max` above 0. Without `max` there is no bar, only the value and the time. |
| `unit` | Text, up to 16. |
| `detail` | Text, up to 500: one line under the bar, such as the last log line. |
| `error` | Text, up to 500: why it failed. |
| `stale_after_s` | 10 to 86400. Unset, a job is stalled after three times the longest of its last five gaps between PUTs, from 10 to 120 s (120 s until its second PUT); the field still reads 120. |
| `message_id` | The bot's own message for this job in the thread, if it posted one. An app draws its card in that message's place. |
| `at` | When the bot measured this, in ms. A PUT with an older `at` than the last is answered `{"job", "stale": true}` and changes nothing. |

`null` clears `value`, `max`, `unit`, `detail`, `error` or `message_id`. `label`, `detail` and `error`
pass the hub's secret masking.

The answer is `{"job": Job}`.

`GET /hub/jobs/{thread}` gives the machine's jobs in a thread and `GET /hub/jobs` its unfinished jobs
in every thread, for a bot that restarted. `DELETE /hub/jobs/{thread}/{id}` removes a job and its card.

## A job

```json
{
  "id": "models",
  "thread_id": "1234567890123456789",
  "machine": "workstation",
  "label": "Model downloads",
  "state": "running",
  "value": 33.2,
  "max": 304.5,
  "unit": "GB",
  "detail": "8 files",
  "error": null,
  "message_id": "1234567890123456790",
  "stale_after_s": 120,
  "started_at": 1796816000000,
  "updated_at": 1796817000000,
  "ended_at": null
}
```

Times are ms by the hub's clock. `updated_at` is when the last PUT arrived, so neither the time a card
says ("No update since 04:12") nor the pace its bar moves at (the time between the last two PUTs)
depends on the machine's clock. A running card says nothing about how fresh it is.

A running job may also have `ends_at`: when it is through at its pace. The hub works it out from the job's
own reports of the last ten minutes, once it has seen three different values over at least half a minute.
It is absent where that is not known: no `max`, a job that waits its turn, one that went back, or an end
more than twenty times further off than what was seen (thirty, once it is there). A bot sends nothing for it.
It does not move with every report: the end told before stands until the whole time is off by more than a
step (a minute under ten of them, five under an hour, an hour under a day and a half). A thread with
background work says when the last of it ends, its job cards too ([thread-activity.md](thread-activity.md), Reading).

## Stalled

The hub checks for stalled jobs every two seconds while any jobs are open. Checks stop when
the last job ends or is removed. They resume when a job starts or the hub restores unfinished
jobs after a restart.

- A `running` job with no PUT for `stale_after_s` (or, when the job set none, three of its own
  recent intervals, as above) becomes `stalled`: the hub changes the state and tells the readers.
- The next PUT with `running` makes it `running` again.
- The bot may PUT `stalled` itself.
- A stalled job of a computer that is here ends as `failed` after twelve hours without a PUT, or twice
  its `stale_after_s` where that is longer. A later PUT of that job or run opens it again.
- After a hub restart the wait starts again: the bot could not reach the hub meanwhile.
- `done` and `failed` end the job (`ended_at`). Saying so again changes nothing but the fields sent. A
  PUT with `running` under the same id starts a new job with that name.
  A retry on the same message updates its card in place. When a new run uses a different
  message, the earlier result stays with its original message. The app receives that result
  under a read-only `@`-prefixed id. It is not a separate job for the bot to manage.

## Cooperative cancellation

The hub offers `job-cancel` to the owner and to bots that ask for it at hello. A script
opts in only if it can stop its own work cooperatively. The reporting bot includes
`cancellable: true`, a fresh `run_id` (a UUID, or 16 to 80 letters, digits, `_` or `-`)
and `at` on the initial PUT. Keep the same `run_id` on every update and use an increasing
`at` in milliseconds, including between runs. Use `X-Job-Run` with that id for DELETE.
Progress-only jobs need no changes. Deleting a card never signals a runner.

1. Only the hub owner with thread access can POST `{"run_id":"…"}` to
   `/client/threads/{thread}/jobs/{id}/cancel`. A stale run or missing opt-in returns 409.
   The returned `job` and `THREAD_JOB` carry `cancel: {id, state: "requested"}`. The job
   remains live. Repeated requests from any owner device return the same request id.
2. Advertise `job-cancel-hook` alongside `job-cancel` at hello. If accepted, read
   `GET /hub/jobs/cancellations` after hello and on each `JOB_CANCEL_REQUESTED`
   gateway event. The hub sends only `{cancel_id}` to the reporting machine after
   saving the request. The event is a wake, never authority to stop anything. No
   polling is needed. Repeat a read if another wake arrives while it is in flight.
   With an older hub the reporting machine reads `GET /hub/jobs/cancellations?wait=1` for `{jobs: [...]}`.
   Omit `wait` for an immediate read. A wait returns on a request or after eight seconds.
   Poll only while registered runs exist. On reconnect check for pending requests again.
   Match thread, job and run, and deduplicate by `cancel.id` across retries. Signal only
   the registered cooperative handler. No command, process id or arbitrary target is accepted.
3. Acknowledge on the same job PUT with `run_id`, `at` and `cancel_id` equal to `cancel.id`.
   Only after the work stops, send `cancel_result: "cancelled"` and `state: "failed"`
   (the terminal state for older clients). A refusal sends `cancel_result: "failed"`,
   `cancel_error` and the actual running or stalled state. The app reads `cancel.state`
   and `cancel.error`. If work finishes normally first, report its actual outcome instead.
   Reading a request, losing a connection or reaching a timeout never confirms a stop.

## Reading

An app knows the hub has these routes from `jobs` in `features` of `GET /client/state`.

- `GET /client/threads/{thread}/jobs` gives `{"jobs": [Job]}`: the unfinished first, then the
  finished, newest first. Who may read the thread may read its jobs.
- `GET /client/channels/{thread}/messages?jobs=1` has `jobs` beside `messages`: those whose
  `message_id` is on that page, so a card stands there from the first frame. Without any there is no such field.
- Gateway event `THREAD_JOB`, to the windows that can see the thread: `{"thread_id", "job"}` on every
  change, and `{"thread_id", "id", "deleted": true}` when a job is removed.

The chat reads the job list once per thread and refreshes it after a reconnect. Each progress
report updates the affected cards and the thread-wide job list. Other messages do not need to
check the list. If a job moves to a different message, both the old and new cards update.

## Kept, and guards

- Finished jobs stay with their thread. Deleting the thread removes its jobs; deleting the message a
  job names in `message_id` removes that job.
- There is no rate limit on PUTs. Two runaway guards: readers get a job's progress at most once a
  second (the newest state last; a change of state goes at once; no PUT is refused), and a thread
  holds 50 unfinished jobs (a new id beyond that is answered 409).
