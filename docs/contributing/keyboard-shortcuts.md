# Keyboard shortcut implementation

Use TanStack Hotkeys (`@tanstack/react-hotkeys`) for rebindable app shortcuts.
The keyboard shortcuts dialog (`?`) and its Customize panel use the
[`appHotkeys` registry](../../packages/worker/start/commands/hotkeys.ts).

## Register a shortcut

1. Declare a default `hotkey` and a `meta.name` in `appHotkeys`. Set `scope` for
   a feature shortcut or omit it for a global shortcut. Use the same `meta.row`
   for alternate bindings of one action and add `meta.range` to show the row as
   a range such as `0` to `9`.
2. Register the action with `useHotkey(appHotkeys['id'], run)` or `useHotkeys`.
   Pass `target` for a particular focus surface or `enabled` for a condition.
3. Render `<ShortcutContext id="context" />` where a scoped shortcut applies. It
   activates the scope while mounted. The dialog lists active contexts first
   among context sections and expands them.

```tsx
// commands/hotkeys.ts
'image.fit': { hotkey: '0', scope: 'image', meta: { name: 'Fit to window' } },

// the feature
useHotkey(appHotkeys['image.fit'], resetFit, { target: surface })
return (
	<div ref={surface}>
		<ShortcutContext id="image" />
		...
	</div>
)
```

Give new contexts an id and a title in `shortcutContexts` in
[`shortcut-catalog.ts`](../../packages/worker/start/commands/shortcut-catalog.ts).
List shortcuts owned by other layers (the Tiptap keymap, a sandboxed viewer
frame, the Kody Desktop menu) in `staticShortcuts` there. The dialog lists these
shortcuts, but Customize does not rebind them.

## Choose keys and focus behavior

- In text fields, shortcuts pause by default except for Escape and chords with
  Control or Command, such as `Mod+Enter` to send or `Mod+S` to save. For a
  sequence such as `G` then `O`, the first key determines that default. Set
  `ignoreInputs: false` to let another shortcut work in a text field.
- `ShortcutProvider` saves changes from Customize in browser storage per user.
- A pending sequence owns its next key, so `G` then `J` goes to jobs even where
  `J` alone has a meaning.
- Choose keys the browser and OS leave free: single letters, sequences, and
  `Mod+Alt` chords.

Arrow, Home, and End navigation inside a list, tree, table, tab list, menu, or
slider stays in the widget.

Record table shortcuts are registered once in the command provider and act on
the row that holds focus, in
[`table-rows.ts`](../../packages/worker/start/commands/table-rows.ts). A table
only mounts the `table` context, so several tables on one page never answer the
same key twice.

In the command menu, the
[Open shortcut](../../packages/worker/start/commands/should-open-on-enter.node.test.ts)
runs the selection from the search field or Open submit button. The default
`Enter` binding leaves other buttons, selects, and textareas to handle the key
normally. Rebinding Open to a different key skips this control check.

The media player has the keyboard while focus is inside the player or on nothing
at all in the primary player, in the page and in fullscreen. An inline player
needs focus within its own controls. Focus in another control, such as the
comment box or the file list, gives the keys to that control.
