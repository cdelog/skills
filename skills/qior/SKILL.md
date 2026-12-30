---
name: qior
description: >
  QIOR, pronounced choir: Question, Implications, Options, Recommendation.
  Prepare decisions the user needs to make, generate portable HTML question
  sheets from JSON with the bundled Node renderer, and act on pasted answers.
  Compare 2 to 12 photos, screenshots, mockups or live HTML pages side by side
  with one command. Use when the user asks for QIOR, a decision sheet, a stack
  of questions, or the question pool, and whenever they need to see, compare or
  pick between images, designs or HTML files. Also use when several decisions
  need the user's judgment, or when a notice says answers are waiting in the
  QIOR pool. Keep routine decisions within the agent's remit.
license: MIT
---
# QIOR

Prepare the decision so the user can answer it in one reading. The agent
writes question JSON and runs the bundled renderer. The renderer owns the
HTML, layout, and interaction code.

## Shape each question

- Ask only for judgment or information you cannot supply within your remit.
- Question: one sentence asking what the user needs to decide.
- Implications: one or two plain sentences explaining what the answer
  influences and how.
- When a question names a pull request, issue or page, include its full
  HTTPS URL in the implications so the sheet links to it.
- Options: two to four short, distinct answers, or up to twelve when the
  user is comparing files. Put A first. When you have a
  recommendation, put it in A and set `recommended` to `true`.
- When exactly two options need the user's judgment and you have no firm
  recommendation, leave `recommended` false or absent. An optional
  `considerB` can explain a real reason to choose B. Omit it otherwise.

That is the whole question: question, implications, then options. Keep the
language direct. Do not add extra explanation blocks to fill space.

Keep question IDs stable across the conversation. Put blocking questions
first. Increment the sheet's revision when you change the questions,
options, or pictures.

## Show the files when the choice is visual

When the options are things the user can look at, put the real files in front
of them. Don't describe a layout, a photo or a design in words when you have
the file. This works for 2 to 12 options, each a picture or a live HTML page.
You can mix the two.

For one comparison, name the files. No JSON is needed:

```sh
node "<skill-root>/scripts/qior.mjs" compare calm.html night.html --out compare.html
node "<skill-root>/scripts/qior.mjs" compare "Beach=1.jpg" "Forest=2.jpg" "City=3.jpg" --ask "Which photo should lead the page?" --out photos.html
```

In a question packet or the pool, give each option its file:

```json
"options": [
  {"text": "Calm, light background", "file": "calm.html"},
  {"text": "Night, dark background", "file": "night.html"}
]
```

To compare each option at several sizes or on several screens, use `files`:
`{"text": "Calm", "files": {"Desktop 1280": "calm.html", "Phone 390": "calm.html"}}`.
A page is laid out at the width in the view's name, so one file can serve both.

- Send pages as they are. Local styles, scripts, pictures and fonts are folded
  in, and the page stays live, so buttons and scrolling work.
- Nothing loads from the internet. The command lists anything a page will miss
  under `warnings`. Save those files next to the page and run it again.
- Use pictures at full resolution, since the user can view actual pixels.
  Resize camera photos to about 2000 pixels wide, to keep the file quick to open.
- The user can view one at a time, flip in place, see all of them side by
  side, and choose from there. You don't need to build a comparison page.
- Files are for things the user looks at. To get wording approved, use `edits`
  in [the pool](references/pool.md), which shows each old and new line as text.

## Choose where the questions go

- **The pool**, when the user has one: `~/.qior/pool.db` exists, or they ask
  for it. It is one live list across all their projects. You keep your part
  of it true, and their answers come back to you. Read
  [the pool guide](references/pool.md) and follow it.
- **A sheet** otherwise, or when they ask for a file. It is a snapshot that
  travels anywhere.
- **Text in the conversation** for one or two quick questions while the user
  is there.

The pool changes where questions wait, not how many you ask. The workflow you
are in, and the trust already built with the user, still decide what is worth
asking. Never add questions because the pool is there.

## Generate the sheet

Requires Node.js 22 or later on the machine generating the file. The person
answering only needs a browser. No npm install, server, API key, or account
is needed for generation.

Resolve `<skill-root>` to the folder containing this `SKILL.md`. Read
[the packet format](references/packet-format.md) when preparing JSON.
The [JSON schema](references/packet.schema.json) describes the input fields.
Use [the example packet](examples/questions.json) as a starting point.

Write the packet to a JSON file and run:

```sh
node "<skill-root>/scripts/qior.mjs" render questions.json --out decisions.html
```

The command prints a JSON result with the output path and byte count.
Use that path to attach or link the HTML file in the current conversation.
For ordinary question sheets, supply content through JSON and leave the
bundled template, CSS, and JavaScript alone.

Paths to compared files resolve relative to the packet JSON. Everything is
embedded, so the generated HTML travels as a single file. The packet format
covers descriptions, widths and the longer `images` form.

Check the validation rules with `node --test "<skill-root>/scripts/logic.test.mjs"`.

If generation is unavailable, say why and give the same questions directly
in the conversation. If the user already has the reusable viewer, they can
load the packet JSON there instead. Generate that viewer with:

```sh
node "<skill-root>/scripts/qior.mjs" viewer --out viewer.html
```

## Respond to the answers

The user copies plain text or JSON from the sheet and sends it back in the
originating conversation. Creating or opening a sheet supplies no answers.

- Plain text puts all responses on one line, separated by semicolons, such
  as `Q1: a; Q2: b | Comment: "Keep it crisp."`. Free text is quoted, with
  embedded line breaks escaped. Match the IDs to the latest question
  sheet in the originating conversation. If a question has since changed,
  clarify that answer before acting. JSON also carries the packet ID and
  revision for matching. Continue with answers whose meaning is clear.
- Echo each explicit decision briefly and act within existing authorization.
  Record it in the project's existing decision log when there is one.
- A custom answer is the user's decision as written. Preserve their notes.
- Clarification requests, deferred items, and unanswered items stay open.
  Answer a clarification in the conversation and update the sheet if needed.
- Accept clear conversational replies, including `1a 2b`, as well as the
  sheet's exported output. Clarify only the ambiguous part of an answer.
- Report what changed after applying the decision. A preference about a
  picture does not grant unrelated publishing or deployment permission.

## Text format

When the user prefers text, use the same structure without a renderer:

```text
1. Should the dashboard open as a compact list or a card layout?
This sets the initial view users see when they open the dashboard.
(a) Compact list. Recommended.
(b) Card layout.
```

No recommendation is required when the choice depends on the user's taste.
For a two option choice, a real reason to consider B can go in B's option
text. Keep A first.
