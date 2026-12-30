# Agent skills

Skills and steering notes for working with coding agents. Each skill lives
in its own folder and follows the [Agent Skills format](https://agentskills.io/specification).

## QIOR

A harness for the human that lets AI agents ask questions and collect decisions.

[Try the demo sheet](https://cdelog.github.io/skills/) in your browser, with
nothing to install. Install the skill with the [skills CLI](https://skills.sh):

```sh
npx skills add cdelog/skills --skill qior
```

![Answering four decisions on a QIOR sheet: picking options, enlarging one of two pictures, adding a note, then copying a one-line reply.](docs/screenshots/demo.gif)

QIOR, pronounced choir, means Question, Implications, Options, Recommendation.
An agent prepares a question sheet, you choose answers, then copy the reply
back into the conversation. Questions can compare pictures or live HTML pages
side by side.

Each item contains one question sentence, one or two sentences explaining
what the answer influences, then two to four options, or up to twelve when
comparing files. A comes first and
carries the recommendation when there is one. The optional note stays visible
after selection. Clicking a selected option again clears the selection.

Choose either format:

Choose the [pool](#the-pool-every-projects-questions-in-one-place) instead when
several agents or projects need you.

| Format | What it provides | Requirements |
| --- | --- | --- |
| [QIOR skill](skills/qior/SKILL.md) | Instructions, Node renderer, HTML template, and examples | Node.js 22 or later to generate files; a browser to answer |
| [QIOR steering note](steering/qior.md) | The same question format directly in the conversation | An agent instruction or steering file |

The skill is a complete folder. The agent supplies JSON and runs the renderer.
It does not need to write HTML for each sheet. The output embeds its pictures,
CSS, and scripts. A sheet works locally with no QIOR server, account, API key, or
network requests. Copying or downloading answers is the return step.

## How it works

Pick an option and add a note when the agent needs more context. Selecting an
option hides the alternate controls. Click the option again to deselect it.

![A question with option A selected and an optional note explaining the decision.](docs/screenshots/choose-an-answer.png)

For a visual decision, compare 2 to 12 photos, screenshots, or live HTML pages.
Click one to open it full screen. There you can flip between options in place,
see them all side by side, view actual pixels, and choose.

![Two design pictures side by side, with option B selected and a note about the colored header.](docs/screenshots/compare-pictures.png)

Copy the generated reply and send it back to the agent. It puts all responses
on one line, with question IDs, selected letters, and any quoted comments or
follow-up questions. Semicolons separate the responses.
Unanswered and deferred questions remain open.

![The compact plain-text reply containing question IDs, option letters, and comments, with a Copy answers button.](docs/screenshots/copy-decisions.png)

These screenshots use the synthetic example packet included with the skill.

## The pool: every project's questions in one place

A sheet is a snapshot. It goes stale once the agent moves on, and each project
makes its own. The pool is one live list that all your agents keep current, on
a page where you answer them project by project.

![The pool page with two projects, questions grouped by topic, and one marked as blocking work.](docs/screenshots/pool.png)

```sh
node skills/qior/scripts/pool.mjs serve
```

Open the address it prints. Then tell an agent that has the skill to put its
questions in the QIOR pool.

- **Grouped to spare you context switches.** You see one project at a time,
  grouped by topic, with blocking questions first.
- **Always current.** Agents reword, answer or withdraw their own questions.
  If one changes while you are reading it, your answer is not applied to the
  new wording. The page shows when each agent last confirmed its list.
- **Follow-ups stay attached.** Choose "Ask first" and the agent's reply comes
  back on the same question, above the options, with everything said before.
- **Quick to clear.** A card leaves the list when you answer it, and Undo
  brings it back. Wording changes come as small old and new cards, so approving
  dozens takes a tap each.
- **To-dos are separate.** A question you can't settle from your chair moves
  to your to-do list. Each to-do names its chat, and "Let's do it" tells that
  agent to get ready while you head there.
- **Nothing disappears.** Settled and withdrawn questions stay in History with
  the reason, and you can reopen them.
- **No opinion on what gets asked.** Your workflow decides that. The pool only
  carries the questions and answers.

Answers wait in the pool until the agent looks. To wake it as soon as you
send, add [a wake command](skills/qior/references/pool.md#wake-agents). The
pool needs Node.js 22.13 or later and nothing else. It is a SQLite file in
`~/.qior`, and the page is reachable only from your computer unless you
allow another address. It does not sync between computers.

## Install the skill

The quickest way is the `npx skills add` command above. It installs into the
current project. Add `-g` to install it for your user instead. Or ask your agent:

```text
Install the qior skill from https://github.com/cdelog/skills into my user skills folder.
Copy the complete skills/qior folder, including scripts, assets, references, and examples.
```

Or copy `skills/qior/` yourself:

| Agent | User location | Project location |
| --- | --- | --- |
| Kiro | `~/.kiro/skills/qior/` | `.kiro/skills/qior/` |
| Claude Code | `~/.claude/skills/qior/` | `.claude/skills/qior/` |

For other agents, use their documented skill directory. Start a new chat after
installation so the agent can discover the skill. This repository does not
install itself or change your agent configuration.

The conventional `skills/qior/SKILL.md` layout also supports skill discovery
tools. The repository uses the same folder convention as
[pstack](https://github.com/cursor/plugins/tree/main/pstack),
[Anthropic's skills](https://github.com/anthropics/skills), and
[Vercel's agent skills](https://github.com/vercel-labs/agent-skills).
These links are format references, not dependencies or endorsements.

## Use the steering note

Copy [steering/qior.md](steering/qior.md) into your agent's steering directory,
or append its contents to an existing project instruction file. Preserve any
instructions already there. In Kiro, a project steering path is
`.kiro/steering/qior.md`.

The note is independent of the skill and requires no Node installation. Use
the skill when you want interactive HTML sheets and file comparisons.

## Generate a sheet

With Node.js 22 or later installed, run these from the repository root.
No npm install is needed:

```sh
node skills/qior/scripts/qior.mjs render skills/qior/examples/questions.json --out output/decisions.html
```

Open `output/decisions.html` in a browser. For your own sheets, replace the
input with a question JSON file. The [packet guide](skills/qior/references/packet-format.md)
and [JSON schema](skills/qior/references/packet.schema.json) describe the input.
Image paths resolve relative to the input file and are embedded in the HTML.

Check an input packet or generate a reusable viewer:

```sh
node skills/qior/scripts/qior.mjs validate skills/qior/examples/questions.json
node skills/qior/scripts/qior.mjs viewer --out output/viewer.html
```

The viewer accepts question JSON or a saved progress file. Its answers live
in the current tab until you copy or save them. It uses no browser storage.

Compare files without writing any JSON. Pictures and HTML pages can be mixed:

```sh
node skills/qior/scripts/qior.mjs compare "Calm=skills/qior/examples/pages/calm.html" "Night=skills/qior/examples/pages/night.html" --out output/compare.html
```

A page keeps working inside the comparison. Its local styles, scripts, and
pictures are folded in, and it runs in a sandbox with no network access.

After installation, use the same commands with the absolute path to the
installed `scripts/qior.mjs`. The skill folder has everything it needs.

## Compatibility and limits

The renderer and its copied-skill workflow are tested with Node. Browser tests
cover local HTML, copy fallback, exports, saved progress, selection toggling,
picture and live page comparisons, and a phone-sized viewport. Actual skill loading in each
agent and opening attachments on physical phones need testing in those clients.

A mobile attachment preview may disable scripts. Open the file in a browser
that supports local HTML, or use the text steering format. An agent needs its
host's file attachment or download capability to deliver HTML remotely.

The sheet sends nothing automatically and does not resume an agent. Return
the answers through the originating conversation. A generated HTML or saved
progress file contains its question content and embedded files. Share it
only where you intend that content to go.

## Development

```sh
npm ci --ignore-scripts
npm test
npm run demo
npm run viewer
npx playwright install chromium
npm run test:browser
```

Playwright is a development dependency. It is not needed by installed skills
or included in generated HTML. To test an installed browser instead, set
`QIOR_BROWSER_CHANNEL` to a Playwright channel such as `msedge`.

To regenerate the README screenshots from the example packet, run
`npm run screenshots`. The capture script opens the generated local file and
uses only the synthetic example content.

The demo page renders [docs/demo/questions.json](docs/demo/questions.json),
a synthetic habit tracker packet. The Pages workflow publishes it on each push
to `main` that changes the skill or the demo. To regenerate the animation,
run `npm run demo:video` with a Chromium-based browser, then convert the
frames with [ffmpeg](https://ffmpeg.org):

```sh
cd output/demo-frames
ffmpeg -f concat -i frames.txt -vf "fps=15,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle" -loop 0 ../../docs/screenshots/demo.gif
```

Generated reports belong in `output/`, which Git ignores. Keep real decision
packets, screenshots, tokens, environment files, and machine-specific paths
out of contributions. See [SECURITY.md](SECURITY.md).

## Repository layout

```text
skills/qior/
  SKILL.md                 Agent instructions
  scripts/                 Node CLIs, renderer, response logic, and the pool
  assets/                  Fixed HTML, CSS, and browser JavaScript
  examples/                Synthetic questions and pictures
  references/              Input guide, JSON schema, and pool guide
  LICENSE                  License retained when the folder is copied
steering/qior.md           Text-only instructions
docs/demo/                 Demo packet and pictures for the published page
tests/                     CLI, response, and browser checks
```

## License

MIT. See [LICENSE](LICENSE). The sample pictures are synthetic mockups created
for this project. No third-party skill text or scripts are bundled.
