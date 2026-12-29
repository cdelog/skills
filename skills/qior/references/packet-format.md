# Question packet

Supply UTF-8 JSON. The renderer uses only Node built-ins. See
[packet.schema.json](packet.schema.json) for the machine-readable format.

```json
{
  "id": "dashboard-round-1",
  "revision": 1,
  "title": "Dashboard decisions",
  "questions": [{
    "id": "1",
    "kind": "question",
    "question": "Which layout should the dashboard use?",
    "implications": "Your choice sets the layout users see when they open the dashboard.",
    "options": ["Compact list", "Spacious cards"],
    "recommended": true
  }]
}
```

`id`, `revision`, `title`, and `questions` are required. Revisions are positive
integers. Use a packet ID that is unique within the project. Keep question IDs
stable, using positive numbers as strings or Q followed by a positive number,
such as `"1"` or `"Q123"`.

`question` is one sentence ending in a question mark. `implications` is a
single string of one or two sentences describing what the answer influences
and how. Sentence quality is the agent's responsibility; structural validation
does not judge the writing.

`options` contains two to four nonempty strings, or up to twelve when comparing
files. They are displayed in order, lettered from A. The first option has priority. Set `recommended: true` only
when A is your recommendation. Omit it when you have none. An optional
`considerB` string is allowed only with two options and no recommendation.
It appears within option B as a reason to consider it.

An optional `origin` string is retained in the JSON answer for routing.
It is not shown as introductory text in the sheet. Omit it unless it helps
the receiving agent identify the conversation.

## Compare pictures and pages

Give each option its `file`. That makes the question a comparison:

```json
"options": [
  {"text": "Compact list", "file": "screenshots/list.png"},
  {"text": "Spacious cards", "file": "mockups/cards.html"}
]
```

To show several screens per option, name each view under `files`. Use the same
view names for every option:

```json
"options": [
  {"text": "Calm", "files": {"Desktop 1280": "calm.html", "Phone 390": "calm.html"}},
  {"text": "Night", "files": {"Desktop 1280": "night.html", "Phone 390": "night.html"}}
]
```

- 2 to 12 options, and 2 to 24 files in all. Every option needs at least one.
- Pictures can be PNG, JPEG, WebP, GIF, AVIF or SVG. Pages are `.html` files.
  Each file can be up to 20 MB. Convert HEIC photos to JPEG first.
- Paths resolve relative to the JSON file. Web addresses are not accepted.
- A file can also be an object, such as
  `{"path": "calm.html", "alt": "Calm home page", "width": 1440}`. `alt`
  describes it for screen readers, and defaults to the option text.
- A page is laid out at its `width`, then scaled to fit. Without one, the width
  is the three or four digit number in the view's name, or else 1280.

[pages.json](../examples/pages.json) compares two live pages at two sizes.
[compare.json](../examples/compare.json) compares three options in two views.

### Live pages

A page's local stylesheets, scripts, pictures and fonts are folded into it. It
runs in a sandbox with no access to the sheet, the pool, browser storage or
the network. The command's `warnings` list what the page will miss: files on
the internet, missing files, and scripts that import other files. For an app
that needs a server or a build, compare its bundled output or screenshots.

### The longer form

A comparison can list its files under `images` instead, with `options` as plain
text and `kind` set to `comparison`. Two images with no `option` are A and B.
Otherwise every image needs an `option` letter, and may have a `view`:

```json
"images": [
  {"path": "a-desktop.png", "alt": "List at desktop width", "option": "a", "view": "Desktop 1280"},
  {"path": "b-desktop.png", "alt": "Cards at desktop width", "option": "b", "view": "Desktop 1280"}
]
```

Use one image per option and view. In place of `path`, an image can carry
`src` with a base64 data URL, or `html` with a complete page. Regular
`question` items have no images.

### What the user sees

The question shows one row per view, wrapping when there are many options.
Clicking a picture or page opens it full screen, with a button to choose it.
Pages scroll together. On a touch screen, swipe to switch options. The keys
and their buttons are:

| Key | Does |
| --- | --- |
| Left, Right, or 1 to 9 | Switch to another option in the same view, in place |
| Up, Down | Change view |
| Z | Switch between fit and actual pixels. Drag or scroll to pan; the spot stays when switching options |
| S | Show every option of the view side by side, as large as fits |
| Esc | Close |

The user can select an option, select it again to deselect, add a note,
write a custom answer, ask a question, or defer. Selecting an option hides
the alternate controls and preserves notes.

## Command interface

```sh
node "<skill-root>/scripts/qior.mjs" render questions.json --out decisions.html
node "<skill-root>/scripts/qior.mjs" validate questions.json
node "<skill-root>/scripts/qior.mjs" compare a.png "Name=b.html" --ask "Which one?" --out compare.html
node "<skill-root>/scripts/qior.mjs" viewer --out viewer.html
```

The CLI works from any current directory. Output paths resolve relative to
that directory. Parent output directories are created as needed. It checks
the packet and loads the supplied files before writing output. Errors go
to stderr and exit with status 1. Success writes one JSON result to stdout.

## Answer interface

The user pastes the sheet's plain text or JSON output into the conversation.
The default plain text puts all responses on one line, using their original
IDs and semicolons between responses:

```text
Q1: a; Q2: b | Comment: "Keep it crisp."; Q3: Answer: "Use another layout."; Q4: Decide later; Q5: Question: "Does this work offline?"; Q6: Unanswered
```

Option text, packet metadata, and closing instructions are omitted from the
plain text. Free text is quoted, with quotes and line breaks escaped as in
JSON, so comments cannot be confused with another response. Notes on unanswered
questions are labeled `Draft comment` to keep them distinct from decisions.
The receiving agent uses the question IDs in the originating conversation.

JSON output retains the full record, including option text, when needed.
It uses `format: "qior.answers.v1"`, `packetId`, `revision`, and
`responses`. Each response has a question `id`, its question text, and a type:

- `option`: `option` is a lowercase letter and `decision` is the option text.
- `custom`: `decision` is the user's text.
- `clarify`: `questionForAgent` is a follow-up, not a decision.
- `defer`: the user will decide later.
- `unanswered`: no answer was supplied.

Optional reasons are retained in `note`. Notes on unanswered questions are
draft context, not decisions. An empty custom answer or clarification blocks
copying until it is completed or cleared.

Save progress downloads a `qior.session.v1` JSON file containing the packet,
embedded files, and response state. Load it into a viewer to resume.
The page uses no browser storage and does not overwrite its original file.
Nothing is sent automatically.
