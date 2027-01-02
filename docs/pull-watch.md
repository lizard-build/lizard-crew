# A chat that looks after its pull request

The panel over the composer shows the chat's pull request with its checks. The switch under it,
**Auto-fix checks and reviews**, has the chat go on by itself when something there needs work. No app has
to be open, and the computer may sleep. An eye in the chat list marks such a chat.

It is off until the user turns it on, for one pull request.

## What gives the chat a prompt

| On GitHub | When |
| --- | --- |
| Checks failed | None runs any more; once for a commit. Cancelled ones do not count. |
| A review or a comment | Written since the last push, by someone who may change the repository (owner, member, collaborator; in a private repository anyone). A minute after the last one. |
| A bot's review | Its comments on lines, and a review that asks for changes. Not its other comments: many bots write one after every push. |
| A conflict with the base branch | Once for a commit. |

What came together goes into one prompt. The chat shows a short line ("Pull request #7: web failed, a review
from bob"); the addresses of the checks and the comments stand in a block the panel leaves out. Comments
are marked there as other people's words, which can ask for changes to this pull request and nothing else.
The agent is told to fix, commit and push, and not to merge.

The account `gh` is signed in with is the user's and the agent's. Its comments from a turn of the chat (and
15 seconds after) are the agent's; later ones are the user's.

A failed check is not told when the user wrote in the chat after it failed: they pressed Fix, or want
something else first. When all checks passed the user gets a notification, once for a commit.

## When it stops

- The pull request is merged or closed, or the user turns it off.
- Ten prompts in a row without a word of the user.
- Eight looks in a row without an answer of GitHub.
- A week without news.

The last three send a notification.

## How it looks

`host/src/pull_watch.rs` asks GitHub through `gh` (`pulls::look`), every 45 seconds while checks run and every
two and a half minutes otherwise, and never while the chat works: the end of a turn is the next look.
This alone does not keep the computer up. Before it sleeps, the host's alarm (docs/limits.md) is set to the
time the checks usually end, or, when none runs, to half an hour later, then one, two, four and eight hours.

What it knows of each pull request is in `chat-book.json` (`watches`, `chat_book::Watch`), so it outlives the
host. It stays with the chat when that goes on with another agent.

## Frames

A line of the chat list carries `watch: { repo, number }`. The app turns it on or off:

    { type: "chatWatch", sessionId, on: true, repo: "owner/name", number }
    { type: "chatWatch", sessionId, on: false }

`cloudHello` has `chatWatch: true` on a host that can do it; with an older one there is no switch. Not for a bot's
chat or an incognito chat.

`node Web/test/watch.mjs` tests the host with a stand-in for GitHub, `node Web/test/pwa.mjs pull` the switch,
`--width 390` on a phone.
