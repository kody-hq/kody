# Agent tooling evaluation

[`tools/evals/agent-tooling`](../../tools/evals/agent-tooling) runs real Claude
Code sessions on small tasks in this repo and counts how often they fall into a
known trap, such as starting `npx` with the wrong Node version. Use it to check
whether an edit to `AGENTS.md`, a skill, a doc or a tool helps agents.

```sh
node tools/evals/agent-tooling/run.ts                     # your working tree
node tools/evals/agent-tooling/run.ts --ref origin/main   # the baseline
node tools/evals/agent-tooling/run.ts --case edit-doc --trials 5
```

It needs a signed-in `claude` CLI and uses that account's quota. A full run is
18 sessions, three at a time (`--concurrency`), on `--model claude-opus-5-6`.

## What a trial does

1. Checks out the commit under test in `~/.cache/kody/agent-tooling-evals`, with
   a copy of your `node_modules` and no git remote. Uncommitted edits count.
2. Runs `claude --print` there with the case's prompt. Project settings and
   skills load. Your own settings, instructions and MCP servers do not. Your
   shell profile does, so its default Node version matters.
3. Scores the transcript. A trial is done when the case's `output`, `answer` and
   `verify` checks hold. It passes when it is done and no command hit a trap,
   even one the agent recovered from.

Sessions run in auto mode and are saved like any other. Transcripts stay in
`.tmp/agent-tooling-evals`. They can contain local paths, so don't commit them.

## Change a case

Edit [`cases.json`](../../tools/evals/agent-tooling/cases.json). `traps` are
patterns looked for in the output of every command. Add one when the same
mistake keeps showing up in real sessions, and write its case from scratch:
never copy a prompt or output from a real session.

Agents vary between runs. Compare at least three trials per case, and look at
trap counts before pass rates.

## What the results led to

- `.claude/settings.json` runs
  [`tools/agent-shell-env.sh`](../../tools/agent-shell-env.sh) when a Claude
  Code session starts. It puts the newest installed Node that matches `.nvmrc`
  first on `PATH` and stops zsh from aborting on a glob that matches nothing.
  Without nvm, or without a matching version, it leaves `PATH` alone.
- `vitest.node.config.ts` runs every node unit test. It used to hold only the
  tests that need a forked process, so most files gave `No test files found`.
