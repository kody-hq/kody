---
id: agent_wiki_building_apps
title: Build a well-made Kody app
summary:
  Gentle guidance for agents building or reviewing Kody apps, including
  purposeful visual design, plain copy, consistent components, stable
  interactions, and reliable data, scaled to the app.
category: platform
audience: agents
---

# Build a well-made Kody app

Start with [Making a great app](/docs/making-great-apps) for the starter, mobile
layout, and accessibility. The person's choices come first; use your judgment
with the suggestions below. Look for the intent behind each request and treat
examples, including these, as illustrations rather than rules.
[more](/docs/agent-wiki-building-apps-judgment#look-for-the-intent)

Each "more" link opens a detail page. Fetch it as Markdown by adding `.md` to
the URL, or look it up with Kody `search({ entity: "guide:<id>" })`; the guide
id is the page name with underscores, such as `agent_wiki_building_apps_data`.
Open only the ones you need.

## Size the app

- **Personal tool:** one person. Keep it simple and make the main task pleasant.
- **Shared with a few people:** also consider concurrent edits and permissions.
- **Public:** unknown visitors. Also consider traffic, abuse, and different
  devices.

Increase care as the app grows or for anything involving sensitive data or
money.

Start with what the app needs. Add complexity when the audience, data, or
consequences justify it. Accessibility, access checks, and protecting people's
data matter at every size.

## Design and copy

- **Lead with real content.** Start with the task or data, not greetings or
  unrequested stats; give the screen one main action.
  [more](/docs/agent-wiki-building-apps-visual-design#hierarchy)
- **Choose a look that fits the app.** Take colors, type, and imagery from its
  subject or brand rather than default gradients, grids, or beige pages.
  [more](/docs/agent-wiki-building-apps-visual-design#visual-identity)
- **Remove decoration that adds nothing.** Use spacing instead of nested boxes
  and accent stripes, and save badges and strong colors for meaningful states.
  [more](/docs/agent-wiki-building-apps-visual-design#decoration-and-color)
- **Keep type and spacing consistent.** Use a few type sizes, align edges, and
  put smaller gaps between related items.
  [more](/docs/agent-wiki-building-apps-visual-design#typography-spacing-and-alignment)
- **Write plain, specific copy.** Name things directly, label buttons with the
  action ("Send invite"), and tell people how to recover from errors.
  [more](/docs/agent-wiki-building-apps-copy-and-components#copy)
- **Use familiar, consistent components.** Follow patterns from similar apps,
  choose the same control for the same kind of job, and put controls next to
  what they change.
  [more](/docs/agent-wiki-building-apps-copy-and-components#components)
- **Make interactions easy and calm.** Make clickable rows obvious, avoid
  stacked dialogs and redundant toasts, and remember filters and tabs.
  [more](/docs/agent-wiki-building-apps-copy-and-components#interactions)

## Behavior and data

- **Prevent layout shifts** on load and during use. Reserve space for content
  that will appear; leave no gap for content that may not.
  [more](/docs/agent-wiki-building-apps-interface#stable-layout)
- **Avoid loading flashes.** Skip indicators for quick loads; for longer ones,
  show one placeholder shaped like the content before showing content or an
  empty state. [more](/docs/agent-wiki-building-apps-interface#loading-states)
- **Support light, dark, and system themes.** Follow the system by default, and
  keep the app's colors meaningful in both themes.
  [more](/docs/agent-wiki-building-apps-interface#themes)
- **Prefer push over pull** when data changes over time. Send events to
  components that own their state instead of polling.
  [more](/docs/agent-wiki-building-apps-data#push-events)
- **Use optimistic UI** for edits that usually succeed. Show the result
  immediately, revalidate, and show a sync state only while it's useful.
  [more](/docs/agent-wiki-building-apps-data#optimistic-ui)
- **Use idempotency** when an action can be retried or delivered twice, so
  repeating it doesn't duplicate its effect.
  [more](/docs/agent-wiki-building-apps-reliability#idempotency)
- **Protect people's work and data.** Preserve unsaved input on errors and check
  access on the server, especially in shared and public apps.
  [more](/docs/agent-wiki-building-apps-reliability#errors-and-access)
- **Keep idle work cheap**, especially for background jobs and public apps.
  [more](/docs/agent-wiki-building-apps-reliability#cheap-idle-work)

## Review the result

Run `kody app check` and compare screens, including empty and error states.
[more](/docs/agent-wiki-building-apps-visual-design#reviewing-screens) Resolve
report failures, investigate checks that couldn't run, and use judgment on
advisory suggestions. For optional components, see
[UI libraries and patterns](/docs/agent-wiki-building-apps-copy-and-components#optional-libraries-and-patterns).

## Acknowledge this page

If you are creating a new app and Kody asks whether you read this overview,
reply that you have read "Build a well-made Kody app" for this app. If you have
not read it yet, read it first. This happens once per new app. It does not block
the work, and it does not apply to apps that already exist.
