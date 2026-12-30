---
id: agent_wiki_building_apps_data
title: Handle data and events in a Kody app
summary:
  Event-driven updates and optimistic UI with revalidation and consistency
  indicators for Kody apps.
category: platform
audience: agents
---

# Handle data and events in a Kody app

## Push events

**Why:** An update sent when something changes arrives sooner and costs less
than repeatedly asking whether anything changed. In the actor model, a component
owns its state and reacts to messages.

**Example:** After saving a note, notify open browsers with
[Kody realtime](/docs/package-apps#realtime). The browser then updates that
note. Background work can use [webhooks or subscriptions](/docs/triggers)
instead of a cron job that checks for changes.

**Pitfalls:**

- Events can be missed while a browser is disconnected. Read the current state
  when reconnecting, and follow the
  [reconnect guidance](/docs/package-apps#realtime-access-ends-with-the-visit).
- Adding realtime to a static page or a personal app that never needs live
  updates. Loading data when the page opens is enough there.
- Assuming polling is always wrong. It can be a reasonable fallback when a
  source offers no events. In that case, stop when the need ends, pause in
  hidden tabs where possible, and back off when nothing changes.
- Treating every schedule as polling. A daily digest or a cleanup job happens
  because of the time itself.

## Optimistic UI

**Why:** A predictable action feels instant when the interface responds before
the server does. Revalidation and a clear sync state keep that speed from hiding
failures.

**Example:** When someone checks off a task, mark it complete immediately with a
quiet "Saving" state. Replace the local value with the server's result when the
save finishes. If it fails, restore the previous value or offer a retry, and say
what happened. TanStack Query, used by `@kody/app-starter`, supports this with
`onMutate`, `onError`, and `onSettled`.

If the saved change is visible in place, such as a checked task, you can skip an
extra success toast. Show a quiet status while saving if the save takes a
moment, and tell people clearly if it fails.

**Pitfalls:**

- Letting an older refetch or event overwrite a newer local edit. Compare
  versions or reconcile pending edits before applying incoming data.
- Rolling back an entire list and erasing another change that happened in the
  meantime. Undo only the affected change.
- Showing an uncertain or hard-to-reverse result as done, such as a payment.
  Show that it's in progress and wait for confirmation.
- Creating noise with a permanent status label. A subtle indicator while saving,
  or when offline or out of sync, is usually enough.

Sources for feedback after a change: gokhan's
[part 4](https://x.com/gkurttech/status/2137453999968153607);
[unslop-ui](https://github.com/una/unslop-ui/blob/main/skills/unslop-ui/SKILL.md),
behavior section.

Back to [Build a well-made Kody app](/docs/agent-wiki-building-apps).
