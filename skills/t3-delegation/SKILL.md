---
name: t3-delegation
description: >
  T3 Code only: use when the t3-code MCP tools (delegate_task,
  orchestrator_capabilities) are in your tool list. Outside T3 Code, ignore
  this skill. Routes every sub-agent through async delegate_task instead of
  the harness's blocking native sub-agent tool (on Kiro, invoke_sub_agent),
  so the user can keep talking to you while children run. Covers task mode,
  admin mode, child briefs and the report format. Load before starting any
  sub-agent, helper agent, worker, delegate or background agent. Use when the
  user asks to delegate, hand off, spin up or fire off an agent, run things in
  parallel or in the background, fan out research, split work across agents,
  or lead, admin, coordinate or orchestrate a multi-step project while they do
  other things.
license: MIT
---

# Sub-agents in T3 Code

## First, check that you're in T3 Code

You're in T3 Code when its MCP server is connected. Look for its tools in your tool list. Kiro lists them as `tool::t3-code::delegate_task`, Claude Code as `mcp__t3-code__delegate_task`. T3 also sends a `<t3_code_instructions>` or `<t3_code_orchestration_instructions>` block on early turns.

If you find neither, you're not in T3 Code. Stop reading this skill and use your harness's normal sub-agent tools. Don't go looking for T3 tools, settings or environment variables.

## How this relates to T3's own rules

T3 Code sends its own orchestration rules in that block and in its tool descriptions. They stay in force: call `orchestrator_capabilities` once per thread, inherit the provider and model unless the user asks otherwise, don't poll a running child, stop one with `task_cancel`, open new top-level threads only when the user asks, and mention threads by their link. This skill fills in what those rules leave open.

## When to start a sub-agent

Only when the user asks for one, or asks for parallel, background or admin work. Do small or contained work directly. A self-contained brief often costs more than a few tool calls.

## Routing: always async delegate_task

Every child goes through `delegate_task` in async mode, which is the default.

- Don't start children with your harness's native sub-agent tool, such as Kiro's `invoke_sub_agent`. A native sub-agent runs inside your turn and returns only when it finishes. The user's messages wait until then, which can be half an hour on a research task.
- Don't pass `mode:"wait"`, and don't `t3_thread_wait` on a child. T3 0.1.10 and later cap these waits at 45 seconds anyway.
- T3's rules send background agent work to `delegate_task`. Treat every child as background work, so T3's "prefer your native tool" branch doesn't come up.

T3 tools can be deferred. On Kiro, load `tool::t3-code::orchestrator_capabilities` and `tool::t3-code::delegate_task` with `load_resource` before the first call. On Claude Code, load them with ToolSearch. Load `task_status`, `task_cancel` and `t3_pending_request` when you need them.

## Task mode: do X and report

1. Dispatch with `delegate_task`. Dispatch independent parts together in one turn, so their completions arrive in one wake.
2. Tell the user in one or two lines what is running, whether it's read-only, and where the result will land. Link each child.
3. End your turn. Don't wait, sleep or poll.
4. When the completion wake arrives, read the result once and check its key claims on disk before passing them on. Then report.

A handed-off investigation ("have an agent look into this") reports back to you, and you give the user the answer. Don't hand them a thread to drive themselves. The child may try a fix if it's confident, keeps a way to roll it back, and writes its findings to a file you can check. Before a child changes shared hardware or the network, check that no other running child depends on it.

## Admin mode: a multi-step project the user isn't watching

Use when the user says they'll be doing other things, or asks you to lead, coordinate or run a project.

- Split the work into items with clear done criteria. Dispatch the independent ones together. Hold an item until the items it depends on have landed.
- Don't do the work yourself, even small items. Edits, commands, builds, renders and device steps all go to workers. While you're hands-on, worker reports and the user's messages wait on you. If something seems too small to brief, brief it anyway or ask the user. Your job is reading reports, spot-checking workers' files, answering the user and tracking items.
- Cap parallel workers. Five is a reasonable default, and three when nobody is watching. Count running, starting and queued children with `t3_thread_list` before each dispatch, and queue the rest. Run only one heavy desktop job at a time across all workers, such as Office automation, an IDE build or browser recording. Too many local agents at once can freeze the machine.
- Workers inherit your model unless the user asked for faster or cheaper ones. On Kiro, workers that need no custom agent run in Kiro's default agent, so they don't start a custom agent's MCP servers.
- Keep a short ledger in each reply: item, child link, status. Status is running, done, blocked or needs a decision.
- On each wake, triage every report. Accept it, send a fix as a new `delegate_task` that carries the findings, or pass a decision to the user. Bring them only real decisions.
- A failed or cancelled worker may have written files without reporting. Before redispatching, list the files changed since it started, and name them in the retry brief so the retry builds on them instead of overwriting them.
- Start a new `delegate_task` for each new job. Send to a finished child with `t3_thread_send` only for a direct follow-up to its own work, because that continues its context.
- When everything is done, give one summary: what changed, where, and what's still open.

## The brief

A child sees only `task`, none of your thread. Write a self-contained brief:

- The goal, in one or two sentences.
- Context: paths, links and facts it needs. Never secrets. If a step needs a credentials file, tell the child to load it in code, take only the field it needs, and never print or dump any part of it. Children told to "mask" secrets have still printed them.
- Limits: read-only, or the files it may change. Pass on the user's rules about commits, pushes and pull requests.
- Done criteria.
- This line: "Do the work yourself in this turn and start no sub-agents. Don't end a turn waiting on something. Report blocked instead." Every turn a child ends wakes you, so a child that pauses to check back costs a wake.
- The report format below, as the last thing it writes.

## The report

Every child ends with:

```
Status: done | blocked | needs decision | failed
Result: one to three lines
Changed: files touched, or none
Evidence: commands run, test output, sources
Open: questions for the admin or the user, or none
```

Long output such as research or logs goes to a file, and the report gives its path.

## Checkouts

- `isolation:"shared"` is the default: children work in your checkout. Parallel children that edit must touch different files. Never give two workers the same output file. Give parallel parts a shared written spec so they stay consistent, and merge them in a later step.
- `isolation:"worktree"` gives a child its own checkout from the last commit, without uncommitted edits. If the user doesn't commit their work, a worktree child won't see their working-tree changes. Share the checkout instead, or put the needed changes in the brief.

## Questions and approvals

- A child's question wakes you. Answer it from context with `t3_pending_request` on the child's thread when you can. Otherwise ask the user and link the child.
- Only the user can grant a child's approval request. Tell them and link the child.
