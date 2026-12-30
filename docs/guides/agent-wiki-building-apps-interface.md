---
id: agent_wiki_building_apps_interface
title: Keep a Kody app's interface stable and comfortable
summary:
  Avoiding layout shifts and loading flashes, and supporting light, dark, and
  system themes in Kody apps.
category: platform
audience: agents
---

# Keep a Kody app's interface stable and comfortable

Start from the components and theme tokens your starter already provides. For
details on mobile layout and accessibility, see
[Making a great app](/docs/making-great-apps).

## Stable layout

**Why:** When content jumps, people lose their place or click the wrong thing.
This applies after the page loads too, while people type, save, filter, or
receive live updates.

**Example:** Give images dimensions or an `aspect-ratio`. When a save fails,
show the message near the action or in an overlay so the rest of the page stays
put. Keep changing numbers, button labels, and status text from resizing their
surroundings.

```css
/* Give the image width and height attributes, or set aspect-ratio. */
img {
	max-width: 100%;
	height: auto;
}
.price {
	font-variant-numeric: tabular-nums;
}
```

Reserve the final size when a picture, button, or message is sure to appear. If
it may never appear, don't leave an empty gap for it; use an overlay or place it
where it won't push other content. Thin scrollbars with
`scrollbar-gutter: stable` also avoid sideways shifts.

**Pitfalls:**

- Inserting a banner above content that someone is reading.
- Replacing existing content with a shorter placeholder during a refresh.
- Reserving empty space for many messages that may never appear, leaving awkward
  gaps.
- Confusing an expected change with an unexpected shift. Opening a section that
  someone clicked is fine; moving an unrelated control under their pointer is
  not.

Sources: gokhan's [part 1](https://x.com/gkurttech/status/2136014514784989589)
and [part 2](https://x.com/gkurttech/status/2136422260567314558);
[unslop-ui](https://github.com/una/unslop-ui/blob/main/skills/unslop-ui/SKILL.md),
behavior section.

## Loading states

**Why:** A spinner that appears and disappears within a fraction of a second is
distracting. Immediate feedback that an action registered is still useful.

**Example:** `@kody/app-starter` waits 300 ms before showing a route's pending
view (`defaultPendingMs`). You can show a long wait with one placeholder shaped
like the content. The `@kentcdodds/package-app-kit` docs describe immediate
press feedback followed by delayed loading indicators.

Use a single placeholder that matches the final content, for example horizontal
rows for a message list rather than a grid of blocks. Show an empty state only
after loading finishes with no data.

**Pitfalls:**

- Chaining a spinner, a skeleton, and then the content.
- Showing "nothing here" before loading has finished.
- Clearing cached content while revalidating it. Keep showing it, and quietly
  indicate a refresh if needed.
- Holding back content that is already available just to keep a minimum loading
  time.

Sources: gokhan's [part 1](https://x.com/gkurttech/status/2136014514784989589);
[unslop-ui](https://github.com/una/unslop-ui/blob/main/skills/unslop-ui/SKILL.md),
behavior section.

## Themes

**Why:** People choose light or dark system settings for comfort, and an app
that adapts feels consistent with the rest of their device. If someone picks a
theme inside the app, remember that choice and still let them return to
following the system.

**Example:** Use semantic tokens that change together:

```css
:root {
	color-scheme: light dark;
	--bg: light-dark(#ffffff, #111113);
	--text: light-dark(#18181b, #f4f5f5);
}
```

When starting from `@kody/app-starter`, edit its existing `public/tokens.css`.

Keep the same meaning for colors in both themes. Most surfaces can stay neutral
in each theme, with stronger colors reserved for selection, status, and the main
action.

**Pitfalls:**

- Hardcoding a white background or dark text in one component.
- Applying a saved theme only after the page first paints, causing a flash of
  the wrong theme.
- Checking contrast in only one theme.

Sources for color and consistency across themes: gokhan's
[part 3](https://x.com/gkurttech/status/2137095387035128179);
[unslop-ui](https://github.com/una/unslop-ui/blob/main/skills/unslop-ui/SKILL.md),
including its review steps.

Back to [Build a well-made Kody app](/docs/agent-wiki-building-apps).
