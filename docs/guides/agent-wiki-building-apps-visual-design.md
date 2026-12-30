---
id: agent_wiki_building_apps_visual_design
title: Design the look and hierarchy of a Kody app
summary:
  How to give a Kody app a visual identity that fits its content, with clear
  hierarchy, restrained decoration, and consistent typography, spacing, and
  alignment.
category: platform
audience: agents
---

# Design the look and hierarchy of a Kody app

Adapted from gokhan's five-part "How to unslop your UI" series and Una's
[unslop-ui](https://github.com/una/unslop-ui/blob/main/skills/unslop-ui/SKILL.md).
These are patterns to consider, not a ban on particular styles. Keep the
person's brand and deliberate choices.

## Hierarchy

Put what people came for first. People scan from the top, so a bookings app can
open on its bookings rather than "Welcome back, Sam" and a row of statistics
nobody asked for.

- When a screen has one thing people mainly want to see, make that real content
  the visual anchor, such as the photo at the top of an event page, a map, a
  chart, or a key number. Lists, settings, and forms are different: people scan
  those for a particular item.
- Give one main action a filled button, for example "Send invoice", and make
  other actions such as "Download" and "Duplicate" quieter.
- Place related information together, such as an order total next to the payment
  button. Put filters and details out of the way only if they get in the way of
  the main content.
- After removing clutter, look again at what's left. Don't remove useful
  information just to make a screen look sparse.

Sources: gokhan's [part 1](https://x.com/gkurttech/status/2136014514784989589),
[part 3](https://x.com/gkurttech/status/2137095387035128179), and
[part 5](https://x.com/gkurttech/status/2137800281685471526), and his
[reply on putting the main content first](https://x.com/gkurttech/status/2137154472556077559);
[unslop-ui](https://github.com/una/unslop-ui/blob/main/skills/unslop-ui/SKILL.md),
hierarchy and behavior sections.

## Visual identity

A generic interface often comes from accepting a default style without
considering the product. Replacing one fashionable default with another, such as
purple gradients with cream backgrounds, serif headings, and terracotta buttons,
can still look generic.

- Choose colors and type that suit the subject or the existing brand. A swimming
  class app for children might use a friendly, heavier typeface and matching
  icons. System fonts remain a good choice when the app should feel native,
  which is the default in `@kody/app-starter`.
- Use real photos for real places, products, or people. If there's no photo, a
  plain empty state that offers to add one is better than an illustration
  pretending to be the real thing.
- Use one consistent set of icons whose size and stroke weight suit the type.
  Emoji are fine in content people wrote themselves.
- Apply the person's choices first through the existing theme tokens, such as
  `public/tokens.css` in `@kody/app-starter`.

Sources: gokhan's [part 2](https://x.com/gkurttech/status/2136422260567314558),
[part 3](https://x.com/gkurttech/status/2137095387035128179), and
[part 5](https://x.com/gkurttech/status/2137800281685471526);
[unslop-ui](https://github.com/una/unslop-ui/blob/main/skills/unslop-ui/SKILL.md),
decoration section.

## Decoration and color

Decoration is most useful when it carries meaning. Common signs that it was
added by habit:

- A colored stripe on the left of every card or row, cards nested inside other
  bordered cards, or a border around every group. Separate groups with space and
  headings. Borders still help in dense tables and between rows, and a color can
  mark real categories.
- Gradients, glows, colored shadows, and grid or dot backgrounds with no
  purpose. A gradient can still hint that more content scrolls into view, and a
  grid belongs on a drawing canvas.
- Small uppercase or pill labels above headings, arrows appended to every
  button, decorative symbols, and numbers like "01, 02, 03" on items that aren't
  steps.
- Sparkle icons on every AI action. Name the action instead, such as
  "Summarize".
- Pulsing "live" dots on things that aren't happening now.
- A status badge on every row. Show exceptions, such as "Delayed", unless people
  scan that status all day.

Keep most surfaces neutral and use color for selection, urgency, errors, or
actual data. If colors themselves represent data, such as calendar categories,
colorful content is appropriate.

Sources: gokhan's [part 1](https://x.com/gkurttech/status/2136014514784989589),
[part 2](https://x.com/gkurttech/status/2136422260567314558),
[part 3](https://x.com/gkurttech/status/2137095387035128179), and
[part 4](https://x.com/gkurttech/status/2137453999968153607), and his
[reply about borders](https://x.com/gkurttech/status/2136107670340083953);
[unslop-ui](https://github.com/una/unslop-ui/blob/main/skills/unslop-ui/SKILL.md),
decoration and hierarchy sections.

## Typography, spacing, and alignment

Small inconsistencies make a screen feel unfinished, especially when several
screens are compared.

- **Type:** Use about three or four font sizes and create further distinction
  with weight and color. Keep phone form inputs at 16 px or larger to avoid
  automatic zooming on iOS.
- **Alignment:** Line up the left and right edges of headings, fields, and
  buttons in the same column. Keep page widths and side margins consistent when
  moving between pages or tabs.
- **Spacing:** Reuse a short scale. Use smaller gaps within a pair, such as a
  label and its field, medium gaps between items, and larger gaps between
  groups. For example, 8, 16, and 32 px. The starter's `--space-1` through
  `--space-4` tokens are a good starting point.
- **Numbers and metadata:** Right-align comparable amounts in tables, use the
  same number of decimals, and apply `font-variant-numeric: tabular-nums`. When
  several facts need comparing, give them their own columns rather than chaining
  them with separators. Breadcrumbs and familiar dates can keep their usual
  separators.
- **Nested shapes:** Match an inner image or control to the outer rounded
  container. If an inner element is inset by a small gap, its radius can be the
  outer radius minus that gap.
- **Crowded text:** If a wide control squeezes a description into a narrow
  column, use a smaller control or move the control below the text.

Unexpected gaps often come from empty wrappers participating in flex or grid
gaps, a minimum height left on hidden content, or padding from nested parents
adding up.

Sources: gokhan's [part 2](https://x.com/gkurttech/status/2136422260567314558),
[part 3](https://x.com/gkurttech/status/2137095387035128179),
[part 4](https://x.com/gkurttech/status/2137453999968153607), and
[part 5](https://x.com/gkurttech/status/2137800281685471526);
[unslop-ui](https://github.com/una/unslop-ui/blob/main/skills/unslop-ui/SKILL.md),
alignment section.

## Reviewing screens

Look at the rendered app before digging into code, and iterate on what you see.
For a personal tool, checking the main screen is often enough. For shared and
public apps, compare the main screens side by side.

- View phone and desktop widths in light and dark.
- Include empty lists, filters with no results, a single item, long names,
  loading, and failed saves.
- Remove unneeded elements before spending time aligning them.
- If alignment looks slightly off, measure element positions and gaps with
  `getBoundingClientRect()`. Code searches for things like gradients or repeated
  badges are only clues; confirm on screen.
- After cleanup, look again at the same widths and states so useful content
  didn't disappear.
- Removing visible text shouldn't remove the accessible name of a control.

Sources:
[unslop-ui](https://github.com/una/unslop-ui/blob/main/skills/unslop-ui/SKILL.md)
and its [README](https://github.com/una/unslop-ui#readme); gokhan's
[reply on iterating](https://x.com/gkurttech/status/2136450147450065205).

Back to [Build a well-made Kody app](/docs/agent-wiki-building-apps).
