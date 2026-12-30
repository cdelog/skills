# Question pool

One live list of the questions every agent has for the user, kept in
`~/.qior/pool.db` on their computer. Each agent owns its own questions. The
user answers on a page, one project at a time. Requires Node.js 22.13 or later.

```sh
node "<skill-root>/scripts/pool.mjs" update packet.json
node "<skill-root>/scripts/pool.mjs" inbox --project "Habit tracker" --source "lead"
node "<skill-root>/scripts/pool.mjs" list --project "Habit tracker"
```

## What belongs in it

- **A question** is something the user can settle by answering it where they
  sit. Shape it as in `SKILL.md`.
- **A task** is something only they can do: sign in, pay, test on a device.
  Never dress a task up as a question.
- **Neither** is anything you can decide or do yourself. Zero questions is a
  normal state.

## Update your part

One packet carries every kind of change. All lists are optional.

```json
{
  "project": "Habit tracker",
  "source": "lead",
  "address": "chat-id-for-the-wake-command",
  "agent": "Habit tracker",
  "complete": true,
  "questions": [{
    "key": "streak-rule",
    "topic": "Streaks",
    "blocking": true,
    "question": "Should one missed day reset a streak?",
    "implications": "This sets how the counter works everywhere.",
    "options": ["Allow one missed day a week.", "Reset on any missed day."],
    "recommended": true
  }],
  "tasks": [{"key": "store-account", "topic": "Launch", "task": "Create the store account.", "detail": "About 10 minutes at https://example.com."}],
  "replies": [{"key": "streak-name", "text": "Most apps say streak."}],
  "close": [{"key": "home-layout", "note": "Built the quiet layout."}]
}
```

- `project` is the name the user knows. Reuse the exact name each time.
- `source` names your role, such as "lead". Keep it the same when a new chat
  takes over the work, so the new chat inherits the questions.
- `address` is where a wake command can reach you. See below.
- `agent` is the name of your chat as the user sees it, so they know where to
  go for a to-do. It defaults to the project name.
- `key` names the decision and never changes. Send the same key again to
  reword a question. The earlier wording stays in its history.
- `topic` groups questions that need the same context in the user's head. Use
  a few broad topics, not one for each question.
- `blocking` means work is stopped until this is answered.
- `complete: true` says `questions` and `edits` are everything you still need answered. Your
  other unanswered questions are withdrawn. Leave it out to add or change a few.
- To compare photos, mockups or live pages, give each option a `file`:
  `{"text": "Calm", "file": "calm.html"}`. Up to 12 options. Paths resolve
  relative to the packet, and the pool keeps its own copy, so you can delete
  yours. Check `warnings` in the result. See [the packet format](packet-format.md).
- Questions also take `considerB`.
- `close` takes `keys`, a list, when one note fits several items.

### Text the user has to approve

When the user approves wording, send each line under `edits`. Each becomes a
small card with Approve, Keep old, Edit and Ask, so fifty go quickly. Never put
a table of old and new text in a page or a picture.

```json
"edits": [
  {"key": "load-failed", "topic": "Words: loading", "where": "When a build fails to load", "old": "Error: {code}", "new": "Could not load the build."},
  {"key": "palette-hint", "topic": "Words: loading", "where": "Under the palette title", "old": "Select a palette, then download", "new": ""}
]
```

- `old` and `new` are the exact text on screen, never a description of a
  change. Use `""` when there is no text. One piece of text per edit.
- `where` says when the user sees it, in their words. `why` is optional, for a
  reason they need in order to judge it.
- Answers come back one per line. Option `a` approves the new text, `b` keeps
  the old, and `custom` holds the exact text to use instead.

Write the packet to a file, so quotes and line breaks survive the shell. The
result lists what changed. Exit code 2 means some items are under `refused`,
each with the reason, and the rest was saved.

## Keep it current

A stale question costs the user more than a missing one. At the end of any
turn that changes what you need from them, send an update:

- **You no longer need the answer:** close it with `"withdrawn": true` and a
  note giving the real reason, such as "Went with SQLite, because the export
  needs it." The user can read it and reopen it.
- **The facts or options changed:** send the same key with the new wording.
- **They answered in the conversation instead:** withdraw it, and put their
  answer in the note.

## Act on answers

Read the inbox when a notice says answers are waiting, when you start work,
and before you act on an assumption you asked about. If your agent can run
commands in the background and be told when they finish, `wait` takes the same
arguments and ends when an answer arrives.

Each item holds the question as answered, the answer, and the earlier thread:

- `option` or `custom`: the user's decision. Apply it, then close the item with
  a note on what you did.
- `clarify`: they need something first. Send a `replies` entry, or put `reply`
  on the reworded question. It returns to them as the same question, with the
  exchange attached. Never open a new question for a follow-up.
- `done`: they finished a to-do by themselves. `note` holds what they found out.

Items stay in the inbox until you close, reword or reply to them.

**When a notice says the user pressed "Let's do it",** they are coming to your
chat to do that to-do with you. Do every part you can first, then give them one
step at a time. Close the to-do yourself when it is finished. It is not an
answer, so it is not in the inbox, and it approves nothing.

**If an answer conflicts with work done since you asked,** don't undo the work
and don't ignore the answer. Reply on the same question with what you did, why,
and what changing it would cost, and let them choose again.

The user alone answers. Never write an answer for them or post to the page's
API. When you talk to them, say how many questions wait in the pool instead of
repeating them.

## Run the page

```sh
node "<skill-root>/scripts/pool.mjs" serve
```

It listens on `http://127.0.0.1:4747`, for this computer only. Agents can use
the pool while the page is down, but answers are sent only while it runs.
Answers save at once. They go to the agent when the user presses Send, or
after two quiet minutes.

`--allow-host name` accepts requests that arrive through a private proxy under
that name. The page has no login, so only do this behind one the user trusts,
and only when they ask.

## Wake agents

Without a wake command, answers wait until the agent next reads its inbox.
With one, the server runs it when answers are sent and when the user asks for
an up-to-date list. The user sets it in `~/.qior/config.json`:

```json
{"wake": ["my-agent-cli", "send", "{address}", "-"]}
```

`{address}` becomes the address from your packet. The message arrives on
stdin. The command runs without a shell. On Windows, start a `.cmd` file with
`"cmd.exe", "/c"` in front. For T3 Code the command is
`t3 thread send {address} -`, with the thread ID as the address.
