# Tokenami setup and migration notes

- The Emotion baseline was captured before the migration. Initial setup and
  baseline capture took roughly five minutes of elapsed local time; the first
  implementation and hydration debugging took roughly seven more. These are
  session timestamps, not estimates of human effort.
- The installed Tokenami package is 0.0.105, but its CLI embeds and prints
  0.0.104. The Vite plugin generates ignored `.tokenami/tokenami.css`; TanStack
  Start serves it as part of the route stylesheet. No separate stylesheet URL
  containing "tokenami" is required.
- Tokenami aliases reference Kody's existing variable values. Dark mode still
  comes from Kody's existing `prefers-color-scheme` declarations, not a new mode
  switch.
- Use configured named selectors with this SSR stack. Inline arbitrary selector
  keys such as `--{&_em}_color` appeared in the HTML attribute but were absent
  from the browser's parsed CSS declaration. TanStack Redact then reported a
  hydration style mismatch; named selectors removed the diagnostic in the
  community mobile tests.
- The compose extractor identifies the literal spelling `css.compose`. Aliasing
  the function to `tokenami` silently changes what the generator finds.
- The CLI check stops after the first source file with diagnostics. The
  planted-bug script runs it once per pair. Plain TypeScript checks and the CLI
  check find different classes of mistake.
- The installed Chromium revision had to be added with
  `npm run test:e2e:ensure`. Gallery interaction waits for hydration before
  attempting to select a tab.
- Existing Emotion style helpers remain where used by unmigrated consumers.
  InputGroup, InputAddon, Textarea and Select retain their Emotion paths; the
  plain Input path is migrated. A few route-level Emotion rules deliberately
  remain, including Community's touch-radius override.
