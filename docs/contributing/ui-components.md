# UI components

Shared UI primitives live in `packages/worker/start/components`. Render these
instead of raw elements or copied style objects. When a primitive lacks
something, extend it here instead of building a one-off. Check rendering with
[UI verify](./ui-verify.md). `kody-custom/no-raw-button-style`,
`kody-custom/no-raw-form-control`, `kody-custom/no-raw-dialog`,
`kody-custom/no-raw-overlay`, and `kody-custom/no-raw-table` reject the raw
forms in `packages/worker/start` and `packages/worker/client`.

Every component passes native attributes through. Refs are ordinary props (React
19), so `ref` reaches the underlying element. Use layout overrides for width,
margins and grid placement. Keep the visual design in the shared component.

## Tokenami

Import `css` from `@tokenami/css` and spread its result onto the element so both
`className` and `style` reach the DOM. Pass overrides as additional arguments.
Tokenami resolves shorthand and longhand conflicts in argument order.

```tsx
import { css } from '@tokenami/css'
import { cardCss } from '#universal/styles/style-primitives.ts'
import { Button } from './button.tsx'

export function SaveCard({ save }: { save: () => void }) {
	return (
		<section
			{...css(cardCss, {
				'--display': 'grid',
				'--gap': 'var(--space_md)',
				'--mobile_gap': 2,
			})}
		>
			<Button onClick={save} {...css({ '--justify-self': 'start' })}>
				Save
			</Button>
		</section>
	)
}
```

Use `css.compose` for reusable static styles and variants. Keep the base
declarations literal so the scanner can extract them. The `static-tokenami-base`
lint rule checks this because even one dynamic value can change the class name.
Use `includes` to share a composition. Call it with the component props to
preserve caller classes, native styles and Tokenami overrides.

```tsx
import { css, type Variants } from '@tokenami/css'
import type { ComponentProps } from 'react'

const note = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_sm)',
	variants: {
		tone: {
			quiet: { '--color': 'var(--color_text-muted)' },
			danger: { '--color': 'var(--color_danger)' },
		},
	},
})

export function Note({
	tone = 'quiet',
	...props
}: ComponentProps<'aside'> & Variants<typeof note>) {
	const [className, style] = note({ tone }, props)
	return <aside {...props} className={className} style={style} />
}
```

When an element only needs a fixed class, use a module-level declaration.

```tsx
const [rowClass] = css.compose({
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
})()

export function LabelRow({ label }: { label: string }) {
	return <div className={rowClass}>{label}</div>
}
```

The [Vite build plugin](../../tools/vite-tokenami-classes.ts) asks Tokenami for
the class during production builds. This keeps the literal declarations out of
both JavaScript bundles. Tokenami still scans the original source for CSS.
Variants, includes, styles and calls with arguments run normally.

- Use `TokenamiProperties` for flat style maps. Pass a composed style directly
  to `css()` or to the receiving component. Copying its properties into a new
  object loses its association with the extracted class.
- Use literal keys for responsive and state rules. When a property has two
  breakpoints, prefer disjoint ranges such as `--between-640-1024_gap` and
  `--mobile_gap`. The scanner can discover overlapping rules in either order.
- Numeric spacing uses 0.25rem grid units. Write measured dimensions with a
  unit, such as `` `${width}px` ``. Use `---name` for local CSS variables.
- On a custom property, `inherit` inherits the variable itself. Use
  `currentColor` for inherited text color. For native inheritance, see the field
  controls' `documentTextStyle` or the config's `globalStyles`.

[The project config](../../.tokenami/tokenami.config.ts) defines the theme,
breakpoints, selectors and grid. The palette is shared with script-free
documents through `packages/worker/public/styles.css`. Vite generates a shared
sheet and a [marketing sheet](../../.tokenami/marketing.config.ts) loaded by the
business and acquisition routes. Keep shared components and `css()` utilities in
the shared sheet. Only static compositions belong in the marketing modules.

Run `npm run styles:build` to generate and verify both sheets outside Vite. Run
`npm run styles:check` for Tokenami diagnostics. Generated CSS stays out of
source control.

## Button

`start/components/button.tsx`

```tsx
<Button variant="primary" size="md" onClick={save}>Save</Button>
<Button variant="secondary" href="/docs">Docs</Button>
<Button variant="ghost" size="sm" iconOnly aria-label="Close"><CloseIcon /></Button>
```

- `variant`: `primary` (default) | `secondary` | `ghost` | `danger`
- `size`: `xs` | `sm` (default) | `md` | `lg`
- `iconOnly`: square button; needs `aria-label`
- `href`: renders a `SiteLink` with the same look
- `mobileFullWidth`: stretches to the row on narrow screens
- Use `pending` to disable the button and set `aria-busy`. With `pendingLabel`,
  both labels reserve space to keep the button width stable.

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
lint rule checks spacing in Tokenami maps and compositions.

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
<label {...css(rowCss)}>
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
```

An inline text link over `SiteLink`, so internal paths navigate on the client
and external paths, downloads, and `reloadDocument` load a new document. It
takes every `SiteLink` prop. Underlines on hover and shows the shared focus ring
on keyboard focus.

- `tone`: `primary` (default) | `muted` (smaller, secondary text) | `prose`
  (always underlined, for a link inside a sentence so it does not rely on color
  alone).
- A link styled as a button is `<Button href>`, not `TextLink`.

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

`tone`: `info` (default) | `error`. Forwards native `div` attributes.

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
and give header cells a `scope`. Wrap a wide table in a `'--overflow-x': 'auto'`
box. The cell defaults have zero specificity, so a cell's own `css()` (numeric
alignment, a sticky first column) always wins. `RecordTable` stays the sortable,
paged list for records.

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
underneath varies (`section`, `article`, `li`, `a`). Pass them to `css()` as the
first argument.

- `cardCss` for a page card, `insetCardCss` for a card inside a card, and
  `cardTitleCss` for its heading. `getSurfaceCardCss({ interactive: true })`
  adds the hover lift for a card that is a link, and drops the motion under
  reduced motion.
- `getAccentCalloutCss({ accentColor })` for a note with an accent bar. A
  callout is not a live region; use `Alert` with a role when the message appears
  after an action.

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
function SourceEditor() {
	return (
		// oxlint-disable-next-line kody-custom/no-raw-form-control -- borderless source editor surface
		<textarea {...css({ '--border': '0' })} aria-label="Document text" />
	)
}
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
