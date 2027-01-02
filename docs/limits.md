# A chat that stopped at its plan's limit

A turn ends because the Claude, ChatGPT or Grok plan has nothing left. The end of the chat then shows
which limit it is and when it is over, with these ways on:

- **Continue with b@x.y**: another account of the same agent (docs/accounts.md). With one signed in this
  happens by itself, unless that is switched off; then it is a button.
- **Continue at 6:21 PM**: the host sends "Continue" itself half a minute after the limit's end. No app
  has to be open and the computer may sleep until then. Cancel takes it back.
- **Continue with ChatGPT**: another signed-in agent goes on at once in the same chat (docs/handoff.md).
  A limit of one model only offers another model instead.

After the time has passed the card has one button, Continue. In the chat list such a chat is under
"rest", not "Needs you", once it is set to go on by itself, with a clock and the time.

## How the host knows

`host/src/limit_stop.rs` reads the agent's own words at the end of a turn, and the time from:

| Agent | The time of the reset |
| --- | --- |
| Claude Code | `rate_limit_event` with `status: "rejected"`: `rateLimitType`, `resetsAt` |
| Codex | the limits Codex last told (`account/rateLimits/updated`) |
| Grok | the limits the host reads for the usage panel (`limits.rs`) |

Without a time there is no "Continue at", only the other account or agent. Not for an incognito chat, a bot's chat
or a chat on a model of the user's own.

What it knows is in the chat book, so it outlives the host: `stops` in `chat-book.json`, by the
conversation's id: `{ agent, window, until, at, start, tries, account, next, with }`. `at` is set while the chat is to go on by
itself; `start` is what the host needs to start the agent again with the same folder, model and effort.
A new turn clears it, whoever begins it.

A chat that meets the limit again within ten minutes of going on waits for the next reset, three times at
most. One whose time passed more than twelve hours ago (the computer was off) stays as it is.

## Frames

A line of the chat list carries `limit: { agent, window, until, at }`. The app sets or cancels:

    { type: "chatLater", sessionId, on: true | false }

`cloudHello` has `chatLater: true` on a host that can do it. With an older host the card shows the other
agent only.

## The alarm

The host sleeps the computer when nobody uses it, so something else has to wake it. Before each pause
it takes the nearest of: the next routine of a bot, the next end of a snooze, the next chat to go on
(`Hub::next_due`), and sets a schedule of its own sandbox to 20 seconds before that (`bots/cloud.rs`):

    POST /api/sandboxes/<this one>/schedules
    { name: "Lizard Crew", at, command: "bash …/bin/wake.sh", timeoutSeconds: 120, keepRunning: true }

Lizard wakes the computer then, `wake.sh` starts the host, and `keepRunning` leaves it up. There is one
such schedule per computer; later times change it (`PATCH /api/sandbox-schedules/<id>`), and with nothing
due it is off.

Lizard answers 400 when it does not know `keepRunning`, and 403 when the account has no schedules. Then the host
makes a small sandbox named `crew-alarm` once, whose schedule wakes this one. The first schedule that
works puts that sandbox away.

`node Web/test/alarm.mjs` tests the alarm with a stand-in for Lizard's API, `node Web/test/pwa.mjs later`
the card and the chat that goes on, `--width 390` on a phone.
