# UI components

Shared UI primitives live in `packages/worker/start/components`. Render these
instead of raw elements or copied style objects. When a primitive lacks
something, extend it here instead of building a one-off. Check rendering with
[UI verify](./ui-verify.md). `kody-custom/no-raw-button-style`,
`kody-custom/no-raw-form-control`, `kody-custom/no-raw-dialog`,
`kody-custom/no-raw-overlay`, and `kody-custom/no-raw-table` reject the raw
forms in `packages/worker/start` and `packages/worker/client`.

Every component passes native attributes through. Refs are ordinary props (React
19), so `ref` reaches the underlying element. Pass `css` to adjust layout
(width, margin, grid placement), not the look.

## Workspace design direction

The signed-in workspace is a productivity app. Design it for people who repeat
the same actions all day.

- **Dense:** data comes first. The workspace runs on a compact scale (13px text,
  28px controls) set by the `--font-size-*`, `--spacing-*`, and `--button-*`
  values in `packages/worker/public/styles.css`. Use the tokens, never a raw
  `rem` font size, so a page follows the scale. Touch and public pages keep the
  larger scale.
- **Icon first:** repeated and familiar actions (export, columns, copy, edit,
  delete) are ghost icon buttons with an `aria-label` and a tooltip. Keep words
  for the one main action on a page and for anything unfamiliar.
- **Light:** at most one solid button per view. No shadows, lifts, or nested
  cards to separate things a line or space can separate.
- **Disclosed:** show what people need every time. Put the rest in a row menu, a
  context menu, or a `Disclosure`.
- **Fast for power users:** an action people repeat also has a command menu
  entry, and a shortcut when it is frequent.

## Button

`start/components/button.tsx`

```tsx
<Button variant="primary" size="md" onClick={save}>Save</Button>
<Button variant="secondary" href="/docs">Docs</Button>
<Button variant="ghost" size="sm" iconOnly aria-label="Close"><CloseIcon /></Button>
```

- `variant`: `primary` (default) | `secondary` | `ghost` | `danger`
- `size`: `xs` | `sm` | `md` (default) | `lg`
- `iconOnly`: square button; needs `aria-label`
- `href`: renders a `SiteLink` with the same look
- `mobileFullWidth`: stretches to the row on narrow screens
- Pending work: set `disabled` and change the label ("Saving..."). There is no
  `loading` prop.

## Stack, Inline, Section, Toolbar

`packages/worker/start/components/layout.tsx` owns spacing between siblings.
Children keep `margin: 0`; the parent sets the gap. A wrapper with no gap
collapses its children together, so reach for these instead of a bare `div`.

- `Stack` stacks children vertically. `gap` takes a spacing token name (`xs`,
  `sm`, `md`, `lg`, `xl`, `2xl`), default `md`. Use `stackCss(gap)` when the
  element is already something else (a `form`, a `Field` wrapper).
- `Inline` is a wrapping row for button groups, toolbars, and meta rows. `gap`
  default `sm`, plus `align` and `justify`. It wraps by default so narrow widths
  never push actions off screen.
- `Section` is a titled block inside a panel: an `h3` (or `h4`), optional
  description and actions, then children in a `Stack`. Panel titles come from
  `AccountManagementPanel`; sub-blocks use `Section`, so headings keep one
  rhythm.
- `Toolbar` lays out search, sort controls, and a count line above a list or
  table.

Spacing props never take raw values. The `kody-custom/prefer-spacing-tokens`
lint rule flags raw rem and px spacing in `css` objects.

## Field

`start/components/field.tsx`

```tsx
<Field label="Email" description="We never share it." error={errors.email}>
	<Input type="email" name="email" required />
</Field>
```

The label wraps the control, so it is labelled without ids. The description and
error get ids only when present and reach the control through
`aria-describedby`; `aria-invalid` is set while `error` is set. Props you pass
to the control win.

- `label` (required), `description`, `error`
- Custom controls join a field with `useFieldControl(props)` and spread the
  result onto the focusable element.

## Input, Textarea, Select

`start/components/input.tsx`

```tsx
<Input type="search" aria-label="Search packages" />
<Textarea name="notes" />
<Select name="plan" size="sm">
	<option value="free">Free</option>
</Select>
```

- `size`: `md` (default, forms) | `sm` (dense toolbars, tables)
- `background`: `surface` (default) | `canvas` (inside a surface card)
- `Input` accepts text-like `type`s only. Use `Checkbox`, `Radio`, or `Button`
  for the others. Native `hidden`, `file`, `range`, and `color` inputs stay raw.
- Never render an unstyled `<select>`. For a searchable list use `Combobox`.

## InputGroup, InputAddon

`start/components/input.tsx`

```tsx
<Field label="Profile slug" description="Your address is kody.codes/@<slug>.">
	<InputGroup size="sm" background="canvas">
		<InputAddon aria-hidden="true">kody.codes/@</InputAddon>
		<Input name="slug" />
	</InputGroup>
</Field>
```

The wrapper draws the outer border, corners, background, and focus ring. The
input has no separate border or focus ring; the addon draws a divider.

- Set `size` and `background` on `InputGroup`, not on the nested `Input`.
- Label the `Input` itself or wrap the group in a `Field`.
- `InputAddon` is static text. Mark it `aria-hidden` when the field's
  description already says the full value.

## Checkbox, Radio, Switch

`start/components/choice-controls.tsx`

```tsx
<label css={rowCss}>
	<Checkbox name="all" checked={allState} onChange={toggleAll} /> Select all
</label>
<Switch aria-label="Enabled" checked={on} onCheckedChange={setOn} />
```

- `Checkbox`: native checkbox. `checked` also takes `'mixed'` for a partly
  selected group (sets `indeterminate`).
- `Radio`: native radio; group them with the same `name` in a `fieldset`.
- `Switch`: `role="switch"` button for settings that apply immediately.
  `checked` and `onCheckedChange` are required. Space and Enter toggle it. Name
  it with `aria-label`, `aria-labelledby`, or a `Field`. Use `Checkbox` for
  values submitted with a form.

## AllowedPackagesPicker

Use `AllowedPackagesPicker` to grant access to any package or a selected list.
Set `defaultAccessLabel` to describe the default policy when access depends on
which packages the user created or adopted. Use `onScopeChange` to distinguish
an empty selection in restricted mode from an explicit switch to any package.
Keep Save disabled for an empty restricted selection.

## ProfilePicker, ProfileTree

`packages/worker/start/components/profile-picker.tsx` picks one agent profile
from a collapsible, searchable hierarchy. Use it wherever someone chooses a
profile; never list sub-profiles flat. Options need `id`, `name` and
`parentProfileId`. Pass `name` to submit the selected id with the form. It wraps
`ProfileTree` (`profile-tree.tsx`), which the Agent profiles page uses directly.

## Dialog

`start/components/dialog.tsx`

```tsx
<Dialog
	open={open}
	onClose={() => setOpen(false)}
	title="Rename file"
	description="Names must be unique."
>
	<Field label="Name">
		<Input name="name" />
	</Field>
	<DialogActions>
		<Button variant="secondary" onClick={() => setOpen(false)}>
			Cancel
		</Button>
		<Button onClick={save}>Save</Button>
	</DialogActions>
</Dialog>
```

Built on Base UI. Focus moves to the first focusable element on open, Tab stays
inside, Escape closes, and focus returns to the opener on close. The page behind
is inert and does not scroll.

- Name it with `title` (rendered as the heading, plus optional `description`) or
  with `aria-label` when the content draws its own heading. Not both.
- `role="alertdialog"` for destructive or irreversible confirmations: an outside
  click never closes it. Otherwise outside clicks are ignored unless
  `dismissOnOutsideClick` is set.
- `open` is controlled. `onClose` runs on Escape or an outside click; the dialog
  closes when you set `open` to `false`, so a pending action can keep it open.
- `size`: `sm` (default, 448px) | `md` (512px) | `lg` (640px)
- `placement`: `center` (default) | `side` (full-height panel from the inline
  end)
- `flush`: drop the padding when the content draws its own sections.
- `DialogActions`: right-aligned, wrapping row for the buttons.

[`ModalDialog`](../../packages/worker/start/components/modal-dialog.tsx) is the
mount-controlled wrapper used by workbook and presentation editors. Mount it
when open, give it a `label` and numeric `width`, and unmount it from `onClose`.
It supplies an exclusive hotkey scope and accepts a `finalFocus` ref. Use
`sidePanel` for the right-edge layout, `flush` for custom padding, or `alert`
for an alert dialog. `dismissOnOutside` opts normal dialogs into pointer
dismissal.

## Disclosure

`start/components/disclosure.tsx`

```tsx
<Disclosure summary="Release an older address">
	<Field label="Former email">
		<Input type="email" name="former_email" />
	</Field>
	<Button type="submit">Send release link</Button>
</Disclosure>
<Disclosure summary="How referrals work" tone="muted">
	<p>...</p>
</Disclosure>
```

Progressive disclosure on a native `details`: a summary with a chevron that
turns when open, and the children in a `Stack` below. It works before hydration
and with find-in-page. Keep the main job of a panel visible, and put secondary
forms, rules, and long explanations behind one.

- `summary` (required): say what opening it reveals.
- `tone`: `primary` (default, link color) | `muted` (smaller, secondary text,
  for "How this works").
- `gap`: spacing token between children, default `md`.
- Native `details` props pass through (`open`, `onToggle`, `name`).
- A `details` that must stay raw (markdown, server HTML) spreads `disclosureCss`
  from `#universal/styles/style-primitives.ts`; `nativeDisclosureCss` adds prose
  styling.

## Menu

`start/components/menu.tsx`

```tsx
<Menu>
	<MenuTrigger render={<Button variant="secondary" />}>Actions</MenuTrigger>
	<MenuContent aria-label="File actions">
		<MenuItem onClick={rename}>Rename</MenuItem>
		<MenuCheckboxItem checked={wrap} onCheckedChange={setWrap}>
			Wrap lines
		</MenuCheckboxItem>
		<MenuLinkItem href="/docs">Open docs</MenuLinkItem>
		<MenuSeparator />
		<MenuItem tone="danger" onClick={remove}>
			Delete
		</MenuItem>
	</MenuContent>
</Menu>
```

Built on Base UI (WAI-ARIA menu button). Enter, Space, or ArrowDown opens it and
focuses the first item, arrows and typing move the highlight, disabled items are
skipped, and Escape or an outside click closes it and returns focus to the
trigger. It is non-modal, so the page keeps scrolling.

- `MenuTrigger` takes `render` to draw as a `Button`.
- `MenuContent` requires `aria-label`. `align`, `side`, and `sideOffset` place
  it; `anchor` and `container` open it at a point (context menus).
- `MenuItem` runs an action; `tone="danger"` for destructive ones.
- `MenuLinkItem` navigates through `SiteLink`; pass `render` for a custom row.
- `MenuCheckboxItem` toggles a setting. Use `MenuRadioGroup`, `MenuRadioItem`,
  and `MenuRadioItemIndicator` for a single choice. `MenuGroup` takes an
  optional `label`; `MenuSeparator` divides items.
- On Escape, the closing menu marks the event handled before forwarding
  `onOpenChange`. Set `scopeHotkeys` on `MenuContent` for an exclusive hotkey
  scope while open; this uses the built-in popup renderer.
- `MenuActions` is the type for `actionsRef` (close from code).

## Workbook charts

Use a gauge for each scalar value against a shared range, or a treemap to
compare leaf sizes across a hierarchy.

- [`GaugeChart`](../../packages/worker/start/charts/gauge-chart.tsx) takes
  labeled values and an optional range (default `[0, 100]`). The pointer clamps
  to the range; optional thresholds color the arc, and an empty display string
  falls back to compact number formatting.
- [`TreemapChart`](../../packages/worker/start/charts/treemap-chart.tsx) takes
  nodes from `workbookTreemapHierarchy`. The helper checks unique IDs, one root,
  existing parents, no cycles, and finite nonnegative leaf sizes with a positive
  total. The chart supports branch drill-down and breadcrumb navigation.

## ProviderMark

Use `ProviderMark` beside a visible provider name on connection screens. It
tries the uploaded logo, the catalog logo and the favicon in order. If no image
loads, it shows the first letter of the label. Set `brandFallback` for a known
provider key to try its built-in mark before the letter. Leave that option off
for user-chosen names. The mark is decorative and hidden from screen readers.

## Tooltip

`start/components/tooltip.tsx`

```tsx
<Button aria-describedby="copy-tooltip" aria-label="Copy">
	{renderIcon('copy')}
	<Tooltip id="copy-tooltip">Copy the prompt</Tooltip>
</Button>
```

A short hint on hover and keyboard focus. Render it as the last child of its
trigger and point the trigger's `aria-describedby` at `id`. It is in the server
HTML, so it works before hydration, never takes pointer events, and Escape hides
it until the pointer or focus leaves.

- `id` is required and must be a fixed string, not `useId`.
- `side`: `top` (default) | `bottom`
- `align`: `center` (default) | `start` | `end` for triggers near an edge.
- Never put the only copy of essential information in a tooltip; touch screens
  never show it.
- `CopyTextButton` takes `tooltip={{ id, text }}` instead.

For controls inside a scrolling panel, use `ControlTooltip` from
`start/components/control-tooltip.tsx`. It renders the hint outside the panel so
it stays visible at the edge. The hint opens below the control by default. Use
`side="right"` for a vertical column of controls.

## Workspace switcher

`WorkspaceSwitcher` and `OrganizationRail` share the current workspace,
destinations and invite count. People who belong to at least three organizations
get a column of tiles beside the sidebar at every width. The personal workspace
counts toward three. Guest access does not. The tiles replace the sidebar
switcher. At 600px and narrower the column is slimmer, and it slides away on a
screen opened from a section (`isSectionRoot` in `start/page-navigation.ts`) so
the page gets the full width. Keep the drawer switcher available on mobile. The
tiles use `UserAvatar` with the `tile` variant: without a photo, organization
tiles show up to two initials from letters or numbers, and the personal tile
uses one.

The workspace header uses
[`CommandTrigger`](../../packages/worker/start/commands/provider.tsx) with
`iconSize="16px"`; the site header uses the default `18px`.

The Work sidebar keeps pinned repositories in the user's chosen order in browser
storage. New pins go at the end of the ordered pins; visits move unpinned
entries in Recent without changing pin order. The
[`preferences` tests](../../packages/worker/start/commands/preferences.node.test.ts)
cover reordering and legacy pins.

## Workspace apps

`WorkspaceLayout` keeps the sidebar beside an open app on desktop. On phones,
the app takes the full panel until the person goes back to Apps. The layout
supplies the app launcher to workspace members.

`WorkspaceAppViewer` keeps the last three apps mounted while you switch between
them. Key it by account and workspace so switching either closes the old frames.
Use `AppMenu` for pinning, opening an app once in the other location and
changing its default. The viewer keeps **Open in browser** in the toolbar.

## Phone navigation

`MobileAppTabs` shows Apps between Waiting and Workspace for members. Outside
collaborators see four tabs. A full-screen app hides the tabs until you go back.
The shell reserves space for the tabs on phones. After hydration, only phones
and Macs that use alerts load the module. The gallery uses `preview` to show the
tabs in a browser.

## Tabs

`start/components/tabs.tsx`

```tsx
<Tabs defaultActiveTab="html">
	<TabList aria-label="Email body">
		<Tab name="html">HTML</Tab>
		<Tab name="text">Text</Tab>
	</TabList>
	<TabPanel name="html">...</TabPanel>
	<TabPanel name="text">...</TabPanel>
</Tabs>
```

WAI-ARIA tabs with automatic activation: ArrowLeft, ArrowRight, Home, and End
move focus and select, skipping disabled tabs. Only the selected tab is in the
Tab order, and Tab moves on into its panel.

- Uncontrolled with `defaultActiveTab` (or the first enabled tab), controlled
  with `activeTab` plus `onActiveTabChange`.
- `variant`: `segmented` (default, a pill track; `size` `md` | `lg`) |
  `underline` (a quiet row for sections of a panel).
- `TabList` requires `aria-label` or `aria-labelledby`.
- `disabled` on `Tabs` disables the whole list; on `Tab`, one tab.

## TextLink

`start/components/text-link.tsx`

```tsx
<TextLink href="/docs">Read the docs</TextLink>
<TextLink tone="muted" href="/privacy">Privacy</TextLink>
<p>Read the <TextLink tone="prose" href="/terms">terms</TextLink> first.</p>
<h2><TextLink tone="inherit" href="/blog/post">Post title</TextLink></h2>
```

An inline text link over `SiteLink`, so internal paths navigate on the client
and external paths, downloads, and `reloadDocument` load a new document. It
takes every `SiteLink` prop. Underlines on hover and shows the shared focus ring
on keyboard focus.

- `tone`: `primary` (default) | `muted` (smaller, secondary text) | `prose`
  (always underlined, for a link inside a sentence so it does not rely on color
  alone) | `inherit` (keeps the surrounding color and weight, for a heading or
  title that links).
- Use `TextLink` for every text link. A bare `SiteLink` or `<a>` with no styles
  renders in the browser's default blue.
- A link styled as a button is `<Button href>`, not `TextLink`.

## BackLink

`start/components/back-link.tsx`

```tsx
<BackLink href={listHref}>Back to credentials</BackLink>
```

The link above a detail page's title that returns to its list or parent. It adds
the left arrow, so pass only the label, without a `←` or chevron. It takes every
`SiteLink` prop, and `css` adds placement such as margins or grid areas. Use it
for every back link, rather than a `SiteLink` with its own color and arrow.

## HandleSuggestion

`start/components/handle-suggestion.tsx`

```tsx
const suggestion = useVerifiedHandleSuggestion(formatProblem?.suggestion ?? null)
<HandleSuggestion suggestion={suggestion} onApply={applySuggestion} />
```

Renders "Try <suggestion>." after a handle format error, with the suggestion as
a link-styled `<button type="button">`. `useVerifiedHandleSuggestion` debounces
the same availability check the username field uses and returns a suggestion
only once it is confirmed free (falling back to `-2`, `-3`, and similar
variants). `onApply` sets the field value and returns focus to the field.

## Badge

`start/components/badge.tsx`

```tsx
<Badge tone="accent">Trusted</Badge>
```

A short, non-interactive status label on a `span`. Badges are the one place a
fully rounded pill is right: they are never pressed, so they should not look
like a Button.

- `tone`: `neutral` (default) | `accent` | `warning` | `danger`. Every tone
  shares one box, so badges in a row line up.
- Forwards native `span` attributes. It adds no role: put any live region on the
  surrounding text.
- `getBadgeCss(tone)` gives the same box to an element that must stay a link or
  button (for example the fork "outdated" control). Keep its focus ring.

## Community search miss

`start/components/community-empty-state.tsx`

The search-miss state offers a package creation prompt. The prompt can target a
personal or team org without changing the org filter used by the clear-search
link. The gallery shows the prompt with its disclosure open.

## PackageSecurityAuditReport

`start/components/package-security-audit-report.tsx`

```tsx
<PackageSecurityAuditReport audit={audit} detail />
<PublicPackageSecurityAuditSection audit={audit} />
```

The graded package security audit: metadata, then one row per rubric criterion
with its severity and grade. A row with evidence, a fix, or a note opens as a
native `details`. `detail` adds owner-only metadata (package version, reviewer,
start and end times) for the approval page. `PublicPackageSecurityAuditSection`
wraps it with a heading and verdict badge for an internet-visible package page;
it never shows the summary, recorder, or prompt. An audit from before the rubric
renders a note instead of grades.

## PageSection

`PageSection` (`start/components/page-section.tsx`) loads one part of a page
with its own query. Give it a `minBlockSize` close to the loaded height and a
placeholder of the same shape, so the content below does not move when the data
arrives. For a section that usually resolves to nothing, pass
`reserveSpace={false}`: it stays out of flow while loading and takes space only
when it has content.

## Alert

`start/components/alert.tsx`

```tsx
<Alert tone="error" role="alert">
	That code expired. Request a new one.
</Alert>
```

A boxed message on a `div`. It sets no role on purpose, because the right one
depends on timing:

- `role="alert"` for an error that appears after a user action.
- `role="status"` for a polite update, such as "Saved".
- No role for a message that is part of the page when it loads.

`tone`: `info` (default) | `warning` (a state that needs attention but is not a
failure, such as a paused conversation) | `error`. Forwards native `div`
attributes.

## Table

`start/components/table.tsx`

```tsx
<Table>
	<caption>DNS records</caption>
	<thead>
		<tr>
			<th scope="col">Type</th>
			<th scope="col">Name</th>
		</tr>
	</thead>
	<tbody>...</tbody>
</Table>
```

A native `table` with the shared cell padding, row rules, and muted column
headers. Compose it from native table elements so screen readers keep row and
column navigation. Name it with a `caption`, `aria-label`, or `aria-labelledby`,
and give header cells a `scope`. Wrap a wide table in `TableScroller` (from the
same module) inside a `Stack` / `minmax(0, 1fr)` track so narrow viewports
scroll within the table instead of clipping. The cell defaults have zero
specificity, so a cell's own `css` (numeric alignment, a sticky first column)
always wins. Use `Table` only for layout tables and edit forms; a list of
records or a report of rows is a `RecordTable`.

## RecordTable (datagrid)

`start/pages/record-table.tsx`, on `@tanstack/react-table`

```tsx
<RecordTable
	ariaLabel="Organization members"
	columns={[
		{ key: 'username', label: 'Username', primary: true },
		{ key: 'joined', label: 'Joined', searchable: false },
		{ key: 'spend', label: 'Spend', align: 'end', sortType: 'number' },
	]}
	rows={members.map((member) => ({
		id: member.id,
		href: member.href,
		cells: {
			username: member.username,
			joined: <TimestampValue value={member.joinedAt} />,
			spend: formatUsd(member.spend),
		},
		values: { joined: member.joinedAt, spend: member.spend },
	}))}
	dataControls={{
		search: { label: 'Search members' },
		exportName: 'org-members',
		visibilityKey: 'admin-org-members',
	}}
/>
```

Give each record its own page. Point the row's `href` at that page and mark its
link column `primary`. Render the list and the detail page separately, including
create and edit forms. Keep list search parameters in the links so a copied URL
can return to the same filters.

Use `RecordBackLink` from `start/pages/record-navigation.tsx` with the list URL.
It returns to the matching browser history entry when available. Router restores
scroll and the table restores its controls and row focus. Give each table a
stable `visibilityKey`. Use `useListState` for other list controls that unmount
during navigation. Keep records, form drafts and credentials out of that state.

`dataControls` adds sortable headers, a Columns menu, paging, and the options
below.

Columns share the width evenly. Give a column with long text a `width` (for
example `'32%'`), and the rest split what is left.

- State is partly controlled. Pass a piece in `dataControls.state` when the
  screen owns it (a URL search param, a server query) and report changes with
  `onStateChange`; the table owns every piece you leave out. `dataControls={{}}`
  is a complete client-side grid. Seed the default order with
  `initialState: { sorting: [{ id, desc }] }`.
- Sort, search, and export read `row.values[key]`, else a string or number cell.
  Give element cells (timestamps, badges, formatted money) a raw value, and set
  `sortType: 'number'` on numeric columns.
- `search`: a built-in search box, for screens without their own.
- `pageSize`: rows per page, default 25. When the table owns its paging, the
  pager hides at ten rows or fewer. Pass `false` for load-more lists.
- `sorting: false`: for partial server lists, where sorting only the loaded rows
  misleads, and for grouped rows (`rowGroup`).
- `exportName`: an Export CSV button for the loaded rows that match, across
  pages, in the visible columns. On a server-paged list that is the current page
  only, unless `exportRows` reads the rest (`readEveryPage` walks a
  page-numbered list). Action columns (`sortable: false, searchable: false`) are
  left out.
- `visibilityKey` and `defaultHidden`: column choices are remembered per table.
- `manual` with `rowCount`: the server already sorted, filtered, and paged. For
  server sorting on a load-more list, combine `manual`, `pageSize: false`, and a
  controlled `state.sorting` (see `admin-users.tsx`).
- `selection`: row checkboxes and bulk actions.

`rowActions` gives each row a menu of what a person can do without opening it: a
trailing button, right-click, long press, and Shift+F10. Rows with an `href`
also get "Open in new tab" and "Copy link", and `danger` actions go last. Offer
Undo in a toast for reversible actions, and confirm the rest in an
`alertdialog`. See `account-email.tsx`.

Every table that is not virtual gets row shortcuts. `J` and `K` move between
rows, focusing the row's link, else its menu button, else its checkbox. `Enter`
then opens the record, or the menu on a row without an `href`. `X` toggles the
row's checkbox when it is enabled, and `.` opens the menu when the table has
`rowActions`. A row with none of these is skipped.

## Toasts

`client/toast.ts`, rendered once by `start/components/toaster.tsx`

```ts
toast.success('Avatar updated.')
toast.error('Could not save.', { duration: null })
```

Use a toast for the result of an action that has no better home on the page.
Errors render as `role="alert"`, the rest as `role="status"`, and every toast
gets a labelled dismiss Button unless `dismissible` is false. Options:
`description`, `duration` (`null` keeps it until dismissed), `dismissible`, and
one `action`. Prefer an inline `Alert` next to the control when the user must
act on the message.

## Cards and callouts

Cards and callouts are style primitives, not components, because the element
underneath varies (`section`, `article`, `li`, `a`). Spread them into `css`:

- `cardCss` for a page card, `insetCardCss` for a card inside a card, and
  `cardTitleCss` for its heading. `getSurfaceCardCss({ interactive: true })`
  adds the hover lift for a card that is a link, and drops the motion under
  reduced motion.
- `getAccentCalloutCss({ accentColor })` for a note on a tinted surface,
  outlined in its accent color. A callout is not a live region; use `Alert` with
  a role when the message appears after an action.
- `getToneOutlineCss(tone)`, or `outlineTone` on `getCardCss`,
  `getInsetCardCss`, and `getSurfaceCardCss`, for a surface that reads as a
  result, a warning, or an error. No colored stripe on one side.

## MediaPlayer

`start/components/media-player.tsx` shares audio and video controls between Chat
and Files. Set `audio` for sound only and `live` for streams without seeking.
Inline players request no metadata until playback and handle shortcuts only
while focused. Set `primary` for the page's main media to preload metadata and
handle keys when focus is on the page body. Give each player a descriptive
`name` and key it by source when replacing media.

```tsx
<MediaPlayer src={url} name="Design review" />
<MediaPlayer audio live src={url} name="Studio broadcast" />
```

## Keyboard shortcuts

Declare rebindable app shortcuts in
[`appHotkeys`](../../packages/worker/start/commands/hotkeys.ts) and register
them where their actions live. Press `?` to see the shortcut list. See
[Keyboard shortcut implementation](./keyboard-shortcuts.md) for scopes,
registration examples, and when to keep keys local to a widget.

## Desktop machine card

`start/components/desktop-machine-panel.tsx` shows the local runner and its
controls in Desktop. The gallery previews the same card with current, outdated,
and unknown runner versions.

## HumanCheckHelp

Plain auth forms use this status message when the human check cannot run. It is
hidden until the fallback script reveals it. Pass `deviceSignIn` when the form
offers sign-in from another device.

## When a raw control is right

Some surfaces are editors rather than form fields (a borderless code editor, a
textarea layered over highlighted text, an inline rename sized to a tree row).
Keep those raw with a reason:

```tsx
{
	/* oxlint-disable-next-line kody-custom/no-raw-form-control -- borderless source editor surface */
}
;<textarea css={sourceCss} aria-label="Document text" />
```

Full-screen viewers (image, video), the command palette, and the avatar crop
editor keep a native `<dialog>` with a `kody-custom/no-raw-dialog` exemption:
they draw their own chrome and capture keys that a standard dialog would not.

The brand mark's context menu stays hand-built with a
`kody-custom/no-raw-overlay` exemption: it opens from the keyboard and lays its
download rows out as a grid. Everything else with a menu, tooltip, or tab role
uses the components above.

`RecordTable`, file previews (CSV, zip), the pricing comparison, the landing
page comparison, and authored markdown or page editor tables keep a native
`<table>` with a `kody-custom/no-raw-table` exemption: each has its own layout
or renders user content with the prose stylesheet.
