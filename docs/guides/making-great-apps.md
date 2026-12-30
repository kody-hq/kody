---
id: making_great_apps
title: Making a great app
summary:
  Start every package app from a recommended starter so it ships with light and
  dark themes, a mobile layout, accessible components, loading and error states,
  and sign-in and storage already wired up. Ask who the app is for, fork a
  starter, fill in content and logic, then run `kody app check`.
category: platform
---

# Making a great app

For design, copy, data and review guidance, read
[Build a well-made Kody app](/docs/agent-wiki-building-apps).

1. **[Ask who the app is for](#ask-who-the-app-is-for).**
2. **[Fork a recommended starter](#fork-a-recommended-starter).**
3. **[Fill in content and logic](#fill-in-content-and-logic)**, keeping the
   starter's design system and states.
4. **[Check it](#check-it)** with `kody app check`.

## Ask who the app is for

Ask who uses it and on which device, the one thing they must do, and whether
visitors sign in and whose data it keeps. Write the answers in the README.

## Fork a recommended starter

`search({ query: "make an app" })` lists up to five validated starters under
"Making an app", ranked, each with a `communityFork` call; pick the one whose
"Use when" fits. If the lookup times out, search shows what it validated.

Recommended examples include `@kody/app-starter` for general apps,
`@kody/dashboard-starter` for dashboards and `@kody/remote-starter` for device
controls.

### What a starter includes

Each starter has a published app entry, an active Community listing, and a valid
`kody.starter` manifest with light and dark theme tokens. `customize` points at
`themeTokens` (color, type, spacing, radius CSS properties), `routes` (pages)
and `content` (copy and sample data). Starters need no build step: Kody bundles
source at publish, so keep it that way (no bundler config or build scripts).

## Fill in content and logic

- **Theme tokens.** Use `--color-bg`, `--color-surface`, `--color-text`,
  `--color-text-muted`, `--color-border`, `--color-primary`,
  `--color-on-primary`, `--color-danger`, `--font-sans`, `--radius`, `--space-1`
  to `--space-4`; restyle via the tokens file.
- **Mobile first.** Check phone width; tap targets at least 48px.
- **Accessible components.** Reuse the starter's buttons, fields, alerts and
  empty states; label every input and icon button.
- **States.** Pending and error views for every request, empty states for every
  list.
- **Sign-in and storage.** Use the starter's session and storage helpers.

Entry, client and publishing details: [Package apps](./package-apps.md).

## Check it

`kody app check` in the package folder inspects the running app in light, dark
and phone width. Resolve report failures, investigate checks that couldn't run,
and use judgment on advisory suggestions.
