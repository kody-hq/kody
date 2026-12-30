---
id: agent_wiki_building_apps_judgment
title: Use judgment when building a Kody app
summary:
  How agents can follow the intent behind app-building guidance and scale their
  effort to the app.
category: platform
audience: agents
---

# Use judgment when building a Kody app

## Look for the intent

A single request or example may express a broader intent, or it may apply only
to that situation. Look for what the person wants to achieve, decide how to
achieve it in this app, and avoid turning one instance into a general rule. This
includes the guidance in these pages.

For example, if someone asks you to make the search box bigger so people can
find it, the underlying problem is finding search. Improving its label or
placement might also help, and another screen that is hard to use deserves its
own look.

Pitfalls:

- Generalizing from one comment, bug, or review note into a new rule for the
  whole app.
- Copying an example from these pages literally when another solution fits
  better.
- Going the other way and avoiding a perfectly good solution because of a
  misunderstood rule.

This applies to visual design too. A gradient, a beige background, or a familiar
font can be the right choice for a particular app or brand.
[Gokhan notes](https://x.com/gkurttech/status/2136450147450065205) that the
interface should carry the developer's intention, and that
[different kinds of apps](https://x.com/gkurttech/status/2137938932817944916),
such as games, can follow different conventions.
[unslop-ui](https://github.com/una/unslop-ui/blob/main/skills/unslop-ui/SKILL.md)
also lists exceptions and says to keep what the user chose.

## Sizing

The same idea can need very different amounts of work. A personal reading list
might just keep its data locally consistent. A shared list can show when another
person changed an item. A public app might also need conflict resolution, rate
limits, and monitoring.

If the audience is already clear from the conversation or the README, use that.
Otherwise, follow the questions in
[Making a great app](/docs/making-great-apps). Revisit the size when the app
starts being shared more widely.

Back to [Build a well-made Kody app](/docs/agent-wiki-building-apps).
