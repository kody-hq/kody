---
id: agent_wiki_building_apps_copy_and_components
title: Write copy and choose components for a Kody app
summary:
  Plain interface copy, real data, consistent component and interaction
  patterns, and optional UI libraries for Kody apps.
category: platform
audience: agents
---

# Write copy and choose components for a Kody app

Adapted from gokhan's five-part "How to unslop your UI" series and Una's
[unslop-ui](https://github.com/una/unslop-ui/blob/main/skills/unslop-ui/SKILL.md).
These are patterns to consider, not a ban on particular styles. Keep the
person's brand and deliberate choices.

## Copy

Write as if explaining the app to someone who is seeing it for the first time.
Avoid advertising language, assuming context the person doesn't have, and jokes
that don't fit.

| Instead of                                          | Prefer                                                                                 |
| --------------------------------------------------- | -------------------------------------------------------------------------------------- |
| A slogan heading such as "Room to breathe"          | The name of the thing: "Storage" or "Backups"                                          |
| "Supercharge", "seamlessly", "effortless"           | A plain description of what the feature does                                           |
| A helper sentence that repeats the field label      | Just the label, adding help only where people commonly need it                         |
| "Good morning, Sam! Here's what's happening today." | A useful heading such as "3 orders to pack"                                            |
| "Submit", "OK", "Confirm"                           | The action: "Send invite", "Archive class"                                             |
| "Oops! Something went wrong."                       | What happened and the way out: "This photo is over 10 MB", with "Choose another photo" |
| Internal names, device IDs, or "Initiate sync"      | Words the app's users know, such as "Hallway lamp" or "Update now"                     |
| Invented statistics, ratings, or activity           | Real data, or nothing                                                                  |

If the cause of an error is unknown, say what is safe: "Not saved. Your text is
still here." Use one format throughout the app for dates, money, and units.
Before publishing, replace or remove the starter's sample content. A rich,
expressive design can still use restrained writing.

Sources: gokhan's [part 1](https://x.com/gkurttech/status/2136014514784989589),
[part 2](https://x.com/gkurttech/status/2136422260567314558),
[part 3](https://x.com/gkurttech/status/2137095387035128179),
[part 4](https://x.com/gkurttech/status/2137453999968153607), and
[part 5](https://x.com/gkurttech/status/2137800281685471526), and his
[replies on writing](https://x.com/gkurttech/status/2136154201277247548);
[unslop-ui](https://github.com/una/unslop-ui/blob/main/skills/unslop-ui/SKILL.md),
words section.

## Components

Look at a few real apps that do a similar job and follow the conventions they
share, such as putting the total near the payment button. Reuse existing
components before creating new ones.

- Use one component for one kind of job. If several settings turn something on
  or off, use the same switch for each rather than mixing switches, checkboxes,
  and menus. Different choices can still deserve different controls.
- Keep titles, rows, and buttons consistent across screens so they feel like one
  app.
- Put a control beside the item it changes. A separate "Quick actions" box is
  more useful for actions that affect the whole page or a selection.
- When an item is already obvious from its content, avoid repeating it in extra
  labels or buttons. Keep accessible names for screen readers if the visible
  label is removed.

A small personal app can reuse its starter's components as they are. As more
screens are added, extracting a shared component helps keep them consistent.

Sources: gokhan's [part 1](https://x.com/gkurttech/status/2136014514784989589),
[part 2](https://x.com/gkurttech/status/2136422260567314558),
[part 4](https://x.com/gkurttech/status/2137453999968153607), and
[part 5](https://x.com/gkurttech/status/2137800281685471526);
[unslop-ui](https://github.com/una/unslop-ui/blob/main/skills/unslop-ui/SKILL.md),
hierarchy section.

## Interactions

- **Rows and cards:** When a row or card opens something, make the whole thing
  open it, while keeping buttons inside it independent. Don't nest those buttons
  or links inside the row's link. Give hover devices a quiet hover fill across
  the row, and keep keyboard access through a real link or button. Avoid opening
  the row when the person was selecting text or dragging.
- **Dialogs:** Complete a related step inside the current dialog rather than
  opening another dialog on top. For risky actions that can be reversed, undo is
  often better than another confirmation prompt. Irreversible actions may still
  need confirmation.
- **Notifications:** If people can see the change, such as a switch turning off,
  the change itself is enough feedback. Use a message when the result is out of
  sight, can be undone, or failed.
- **Motion:** Show content immediately when it's available. Use animation mainly
  to explain a change the person made, and respect reduced-motion preferences.
- **Remembered views:** Keep filters, search, and tabs in the URL when people
  would want to reload, share, or go back to that view. Read them on load and
  make Back work. Don't put private text in URLs.
- **Scrollbars:** Keep them unobtrusive, and avoid letting them shift content
  sideways when they appear. CSS `scrollbar-gutter: stable` can help.

Sources: gokhan's [part 1](https://x.com/gkurttech/status/2136014514784989589),
[part 3](https://x.com/gkurttech/status/2137095387035128179),
[part 4](https://x.com/gkurttech/status/2137453999968153607), and
[part 5](https://x.com/gkurttech/status/2137800281685471526);
[unslop-ui](https://github.com/una/unslop-ui/blob/main/skills/unslop-ui/SKILL.md),
behavior section.

## Optional libraries and patterns

These are options. Reusing your starter is usually enough.

- **Kody starter components:** `@kody/app-starter` includes labeled fields,
  buttons, alerts, loading rows, and empty states. `@kentcdodds/package-app-kit`
  offers optional styles and helpers for other Kody apps.
- **Native HTML:** `<dialog>`, `<details>`, `popover`, and form controls cover
  many needs without a dependency.
- **Accessible component primitives:**
  [Radix Primitives](https://www.radix-ui.com/primitives) and
  [Base UI](https://base-ui.com) provide unstyled React components for menus,
  dialogs, and similar controls.
- **Adaptable components:** [shadcn/ui](https://ui.shadcn.com) offers component
  source you can copy and adapt.
- **Plain CSS:** [Pico CSS](https://picocss.com) and
  [Open Props](https://open-props.style) suit apps that don't use React.

Kody starters are buildless, and Kody bundles declared dependencies on publish.
Before adding a library, check that it works without a local build step and fits
the app's framework. See
[browser dependencies](/docs/package-apps#import-maps-and-externals).

Back to [Build a well-made Kody app](/docs/agent-wiki-building-apps).
