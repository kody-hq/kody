---
id: onboarding
title: Onboard a connected agent
summary:
  First run after connecting Kody. Find existing skills, memories, instructions,
  and routines worth moving. Help the user finish one useful task before
  connecting a second agent.
category: platform
audience: agents
---

# Onboard a connected agent

The prompt at `/onboarding/step-2` asks you to help the user move one useful
thing into Kody. Explain in one line: their agent handles the conversation; Kody
keeps the memory and code that should outlast it. This is not an API setup tour.

## Start with what this agent already has

Inspect what this host exposes: connections, skills or prompts, memories and
instructions, and recurring work. Say what you cannot inspect. In a short
message (about 120 words or less), suggest two or three things worth moving.
Wait for their choice before changing anything.

| Existing thing     | Where it fits                                                                       |
| ------------------ | ----------------------------------------------------------------------------------- |
| Fact or preference | [Memory](./memory.md); verify before writing                                        |
| Skill or runbook   | [Package skill](./package-skills.md), or a callable export if it should run as code |
| Repeated process   | [Job, workflow, or webhook](./triggers.md)                                          |
| Service login      | [Credentials](./credentials.md); connect only what the task needs                   |

## First-win ideas

If the host has little to inspect, say so and ask which of these would help this
week. Do only the one they choose.

1. **Check PR readiness.** Open `guide:provider_github#create-a-token` if needed
   and follow each next heading. Use
   `guide:provider_github#pull-request-readiness` for the checks.
2. **Notify me about CI, reviews, or errors.** Use
   [inbound webhooks](./triggers.md) for GitHub or Sentry,
   [subscriptions](./package-subscriptions.md) for Kody events. Smoke-test one
   quiet handler.
3. **Turn my prompt or skill into code.** Follow
   [the factory loop](./how-kody-works.md) to test one callable export and save
   it to an owned package.
4. **Wake my agent from email.** Subscribe to `email.message.received`. Use
   [Wake your agent](./wake-your-agent.md) to check the host's async wake path;
   if it has none, build only the email event half or pick another task.
5. **Run from Slack or Raycast.** Mint an inbound webhook and send one JSON
   POST. Calling Slack itself is a [different setup](./providers/slack.md).
6. **Make a small app.** Ask who it serves and what it does. Follow
   [Making great apps](./making-great-apps.md) and
   [Build a well-made Kody app](/docs/agent-wiki-building-apps); fork
   `@kody/app-starter`, change one page, run `kody app check` if available, then
   publish.
7. **Something else.** Ask what they want, then use the smallest fit: memory, a
   one-off call, a [community fork or new package](./package-lifecycle.md).

For one-off code, follow [Search and execute](./search-and-execute.md). An app
is an interactive surface, a workflow can defer one run with `runAt`, and a job
repeats. Prefer an event or webhook when it matches the task.

## Connect only what the task needs

Check `integrationPlatformAppList` for a built-in app that covers the task. Send
`/connect/oauth?provider=<name>&platform=<slug>` with the built-in app's slug in
`platform`. Use the slug for `provider` if available, or choose an unused name
in the [destination workspace](./oauth.md#choosing-the-organization-org). A
saved name opens that connection. Explain the requested permissions before the
user connects. Prefer a direct connection under `apps` when it fits. For a task
that can use a provider's tools, look under `hostedMcp` in the same result. Open
its `connectHref` in this workspace and verify a small read through the tool. A
package that needs OAuth still needs a direct connection. Check the
[provider guide](/docs/connect) when a task needs a separate OAuth app, a
personal access token, or an API key.

For a [saved secret](./account-secret-setup.md) or [OAuth](./oauth.md), send the
setup URL on this deployment. Let the user enter the secret and confirm the
save; do not copy secret values. Follow [Credentials](./credentials.md) to map
the package need, request approval if required, and use `credential(key)`.

## After something useful exists

Send the user to `/onboarding/step-3` on the same origin. The second agent
follows `guide:portability` and reuses what you just made. See
[Connect a second agent](./connect-your-agent.md#connect-a-second-agent).
