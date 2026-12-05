# Waiting

Waiting is the current-state queue of things only **you** can clear. Open
**`/@<slug>/-/waiting`** from Account while signed in. Desktop puts Account in
the header to the left of the avatar; the avatar goes to your public profile
(`/@username`).

Items are derived from live account state. They disappear when the gate clears.
There is no read/unread mark, archive, or notification table.

Start with [what shows up](#what-shows-up), or see
[how Waiting differs from Activity and Email](#not-activity-not-email) and
[how to ask your agent](#ask-your-agent). The page loads reminders and
invitations first, then adds status and setup cards. Its empty state is
**Nothing is waiting on you.**

## What shows up

| Gate        | What appears                                                                                                                                                                               |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Account     | Verify or change email; invitations; plan caps                                                                                                                                             |
| Credentials | User-actionable OAuth and MCP reconnects, expired user Keys (three, then more). Non-expiring tokens without refresh tokens stay healthy.                                                   |
| Automations | Up to three paused jobs, subscriptions, or webhooks, only for their enabler; restores after access returns and an event runs                                                               |
| Packages    | Held publishes and [merge requests for packages you can publish](../../packages/worker/src/mcp/waiting/merge-request-signals.node.test.ts); elevated open error rate links to Activity     |
| Setup       | Resume `connect-agent` or `connect-second-agent` unless dismissed. First search, memory, execute, package, job, integration, Key, and Discord cards clear independently of wizard dismiss. |

Unknown probes do not invent cards. Discord requires an official guild
membership; if a linked account cannot be checked, hide the card. Missing Key
names use the error's `nextStep` and `/connect/secret-set`. Session approvals
stay in that session. Provider outages are displayed in Integrations, not
Waiting, and do not emit `integration.auth.failed`.

## Not Activity, not Email

- **[Activity](./activity.md)** is run history: jobs, apps, webhooks, and
  triage. Waiting does not copy that error list.
- **[Email](./email-primitives.md)** is your mailbox. Waiting does not send
  mail.

## Ask your agent

Call `waitingSummary` in the `account` domain for the same self-scoped queue.
For run history call `runSummary`.
