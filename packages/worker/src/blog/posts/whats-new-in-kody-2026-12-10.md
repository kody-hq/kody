---
title: What's new in Kody: an office suite in Files, runs on your machines, and merge requests
date: 2026-12-11
description: The video roundup for November 28 to December 10, 2026: Pages, Presentations, and Workbooks in Files, background runs on your own machines, merge requests for packages, a real Notifications page, and more.
order: 1
category: updates
series: whats-new-in-kody
---

> [!WATCH-VERTICAL] https://www.youtube.com/watch?v=6R3N7KKSpvU Watch: What's
> new in Kody, Dec 10, 2026

Hey, it's Kent. I recorded this one in costume, on my way into a rehearsal for A
Christmas Carol, so you get me in a top hat this time. Here's what's new in Kody
since the last episode, in the order I cover it in the video. If you want every
change, the weekly release posts are linked at the bottom.

## Files is an office suite now

**What changed:** Files does Pages, Presentations, and Workbooks now, all on the
same multiplayer editing. Pages get templates, backlinks, nested lists, and Word
and Markdown import and export. Presentations get slide arrangement, private
speaker notes, live audience sync (the audience never sees your notes), and a
PowerPoint download. Workbooks get formulas, charts, filters, formatting, and
Excel import and export. Presence shows who or what is editing, with a terminal
icon for the Kody CLI and a robot for an agent Kody doesn't recognize. And when
an agent replaces or deletes text in a file you have open, you see it happen:
its cursor selects the text first, then the change lands and its highlight
fades.

**Why it matters:** This is turning into a big part of what makes Kody your
business operating system. You and your agents work in the same documents, the
same decks, and the same spreadsheets, at the same time, and you can always see
who changed what.

**Try it:** Files is behind a feature flag and on for a handful of orgs right
now. If you want a peek, ask on the [Kody Discord](https://kcd.im/kody-discord).

## Your background work runs on your machines

**What changed:** You've heard about execution contexts. Now your background
work uses them too. Automations, webhook deliveries, workflow steps, nested
`execute` calls, and publish builds that don't name a target follow your own
execution-context chain instead of landing on Kody cloud. If every machine in
the chain is offline or busy, the run falls back to Kody cloud right away
instead of waiting in line. Pins and overrides you set still behave as before.
Workspace Overview and Activity now show whether each run finished on Kody
cloud, on one of your machines, or through `kody execute --local`. And runs on
your machines got close to cloud speed.

**Why it matters:** That computer you have lying around can do the background
work that's triggered by a schedule, a webhook, or an event, with access to the
folders and commands you grant it on that machine. And you can always see where
a run actually happened.

**Try it:**
[Execution contexts docs](https://kody.codes/docs/execution-contexts).

## Merge requests for packages

**What changed:** Lock a package and its `main` is protected. Instead of pushing
straight to `main`, a change lands through a lightweight merge request that you
open, review, or reject on the website or with
`kody package mr open|list|show|reject`. When an agent opened the request, you
merge on the website. Unlocked packages can still push to `main` and publish as
before. Package repos have a **Merge requests** tab with an open-count badge.
Codemods go through the same door, so they can't publish past a package lock
anymore. When you merge, it publishes as you. And the capability approval page
now shows what changed since you last approved: added, removed, and changed
capabilities, credentials, hosts, and app access.

**Why it matters:** Most of the time you don't need to look closely at the code
in your packages; the models are getting really good at this. For a long time
you've been able to lock a package so an agent can't change it. Now locking also
protects `main`: your agent can still propose any change it wants, and you
decide what merges.

**Try it:** The
[package lifecycle docs](https://kody.codes/docs/package-lifecycle) cover
pushing a branch and opening a merge request.

## Team members connect their own accounts

**What changed:** An org owner sets up an OAuth app once, like Google, as a team
integration. Then each member connects their own account through it and gets
their own credential, pinned to that org. Members can reconnect, disconnect, and
edit their own connection. Admins can see a member's connection and revoke it,
but they can never use it or see its tokens.

**Why it matters:** Your team authenticates through your org's OAuth app, so you
get to manage it, and each person still owns their own credential. No more
dead-end permission errors for teammates who weren't the one who set it up.

**Try it:**
[Connect your own account through an org's app](https://kody.codes/docs/oauth#connect-your-own-account-through-an-org-s-app).

## A real Notifications page

**What changed:** There's a Notifications page now. For each kind of
notification, you pick where it reaches you: Email, App, Browser, or your Agent.
Browser means real web push, with a switch for each device. Account and security
notices never go to an agent.

**Why it matters:** Your agent can find out about things in your account that
need your attention, and you decide exactly which ones and where everything else
goes.

**Try it:** [Notifications](https://kody.codes/account/notifications).

## Faster again

**What changed:** The web interface got a bunch of speed work. Ranked search
went from three to six seconds down to about one. Clicking around reuses your
account's data instead of fetching it again. And pages arrive laid out, so they
stop jumping around while they load.

**Why it matters:** Most of the time you'll work with Kody through your agent,
but when you do open the website, it should feel quick.

## A status page on its own domain

**What changed:** The status page moved to
[status.kody.build](https://status.kody.build). It's on a separate domain so a
DNS problem with the main site can't take the status page down with it. It also
checks more than whether the site loads: a scheduled probe runs a real package
with a real mapped credential, opens a "Package execution" incident after three
failed checks, and resolves it after two passing ones.

**Why it matters:** If package execution breaks, we find out right away, not
when you tell us.

**Try it:** Bookmark [status.kody.build](https://status.kody.build).

## Experiments: MCP Events and WebAssembly

**What changed:** MCP Events lets Kody wake your agent when something happens.
It works with ChatGPT today, and this time we fixed callback delivery and made
it faster. We're also piloting MCP Tasks. Separately, packages can ship
WebAssembly, with every binary shown by its hash on the approval page and
revocable by an admin.

**Why it matters:** An event that wakes your agent and a long task it can check
on are where agents go next, and WebAssembly opens up a lot of what packages can
do.

**Try it:** MCP Events is an experiment: turn it on at
[Experiments](https://kody.codes/account/experiments) and read the
[MCP Events docs](https://kody.codes/docs/mcp-events). WebAssembly in packages
is in early access for a few orgs, and MCP Tasks is an early pilot, so neither
is something you can turn on yourself yet.

## Rapid fire

- **Keyboard shortcuts everywhere.** Press `?` for the full list. `Mod+K` opens
  search and commands, `/` focuses search, and `G` then a key jumps around.
- **Finder-style Files columns.** Drag a divider to resize a column,
  double-click to fit, or Option-drag to resize them all.
- **An Apps rail on your overview.** Workspace Overview shows your most recently
  updated package apps as tiles.
- **Multiple accounts in the desktop app and the CLI.** `kody account list`,
  `kody account use`, and `kody account add`. Sign in with the CLI or the
  desktop app and the other one is signed in too. Switching accounts in the
  browser is still flagged.
- **Graded security audits.** Package security audits are graded against a
  rubric, with evidence and a fix for every failure.
- **Tighter permissions.** We tightened a lot of permissions. For example,
  revealing a secret now takes `secret:read`, so someone who can edit a
  credential can't read its value, and removing a member also revokes their
  pending invites.

## The full list

This episode covers November 28 to December 10, 2026. For every change across
that window, read the weekly release posts (November 28 to December 4, and
December 5 to December 11):

- [Kody weekly: Merge requests for packages, apps act as publishers](/blog/kody-weekly-2026-12-04)
- [Kody weekly: Collaborative office in Files, shared sign-in](/blog/kody-weekly-2026-12-11)

We're working on some other things behind the scenes that will have a big impact
on Kody, so stay tuned. In the meantime, give Kody a whirl at
[kody.codes](https://kody.codes) and tell me what you're building and what you
want next. That's what's new in Kody. Have a good one.
