import { css } from '@tokenami/css'
import { stackCss } from '../components/layout.tsx'
import { useState } from 'react'
import {
	HotkeysProvider,
	useAppHotkeyList,
	useFormatForDisplay,
	useHotkey,
	useHotkeyScopesState,
} from '@tanstack/react-hotkeys'
import { colors, radius, spacing } from '#universal/styles/tokens.ts'
import { Button } from '../components/button.tsx'
import { Dialog } from '../components/dialog.tsx'
import { appHotkeys } from './hotkeys.ts'
import {
	groupShortcuts,
	type ShortcutRow,
	type ShortcutSection,
} from './shortcut-catalog.ts'
import { ShortcutSettings } from './shortcut-settings.tsx'

/** Lists every named shortcut: global first, then this page's contexts. */
export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
	return (
		<HotkeysProvider scope="shortcuts-dialog" exclusive>
			<ShortcutsDialogContent onClose={onClose} />
		</HotkeysProvider>
	)
}

function ShortcutsDialogContent({ onClose }: { onClose: () => void }) {
	const [customize, setCustomize] = useState(false)
	const [recording, setRecording] = useState(false)
	const hotkeys = useAppHotkeyList().map((item) => item.appHotkey)
	const { active } = useHotkeyScopesState()
	const { global, sections } = groupShortcuts({
		hotkeys,
		current: active,
		available: (id) => id !== 'desktop' || 'kodyDesktop' in window,
	})
	useHotkey(appHotkeys['shortcuts.open'], onClose, {
		requireReset: true,
		enabled: !customize,
		// A global app hotkey, registered here in the dialog's own scope.
		scope: 'shortcuts-dialog',
	})
	return (
		<Dialog
			open
			onClose={() => {
				if (!recording) onClose()
			}}
			size="lg"
			dismissOnOutsideClick
			flush={customize}
			{...(customize
				? { 'aria-label': 'Customize keyboard shortcuts' }
				: {
						title: 'Keyboard shortcuts',
						description:
							'Global shortcuts work everywhere. This page comes first in the list below.',
					})}
		>
			{customize ? (
				<ShortcutSettings
					backLabel="Back to shortcuts"
					onBack={() => setCustomize(false)}
					onRecordingChange={setRecording}
				/>
			) : (
				<>
					<section aria-labelledby="shortcuts-global" {...css(stackCss('xs'))}>
						<h3 id="shortcuts-global" {...css(sectionTitleCss)}>
							Global
						</h3>
						<Rows rows={global} columns />
					</section>
					<section aria-label="Shortcuts by context">
						{sections.map((section) => (
							<ContextSection key={section.id} section={section} />
						))}
					</section>
					<div {...css(footerCss)}>
						<span>
							Shortcuts pause while you type in a text field.{' '}
							<Combo hotkey="Escape" /> closes.
						</span>
						<span {...css({ '--flex': 1 })} />
						<Button
							type="button"
							variant="secondary"
							size="sm"
							onClick={() => setCustomize(true)}
						>
							Customize shortcuts
						</Button>
					</div>
				</>
			)}
		</Dialog>
	)
}

function ContextSection({ section }: { section: ShortcutSection }) {
	return (
		<details
			open={section.current}
			data-current={section.current ? '' : undefined}
			{...css(detailsCss)}
		>
			<summary {...css(summaryCss)}>
				<svg
					aria-hidden="true"
					width="12"
					height="12"
					viewBox="0 0 16 16"
					fill="currentColor"
					{...css({
						'--color': colors.textMuted,
						'--transition': 'transform 120ms',
					})}
				>
					<path d="M5 3l6 5-6 5z" />
				</svg>
				{section.title}
				<span {...css(countCss)}>
					{section.current ? 'On this page, ' : ''}
					{section.rows.length}{' '}
					{section.rows.length === 1 ? 'shortcut' : 'shortcuts'}
				</span>
			</summary>
			<div {...css({ '--padding-bottom': spacing.md })}>
				<Rows rows={section.rows} />
			</div>
		</details>
	)
}

function Rows({
	rows,
	columns = false,
}: {
	rows: Array<ShortcutRow>
	columns?: boolean
}) {
	return (
		<dl
			{...css({
				'--margin': 0,
				'--display': 'grid',
				'--grid-template-columns': columns
					? 'repeat(auto-fill, minmax(min(240px, 100%), 1fr))'
					: '1fr',
				'--column-gap': spacing.lg,
			})}
		>
			{rows.map((row) => (
				<div key={row.action} className={rowClass}>
					<dt {...css({ '--font-size': '14px' })}>{row.action}</dt>
					<dd className={keysClass}>
						{(row.range && row.keys.length > 2
							? [row.keys[0]!, row.keys.at(-1)!]
							: row.keys
						).map((hotkey, index) => (
							<span key={index} className={keyGroupClass}>
								{index > 0 ? (
									<span className={separatorClass}>
										{row.range ? 'to' : 'or'}
									</span>
								) : null}
								<Combo hotkey={hotkey} />
							</span>
						))}
					</dd>
				</div>
			))}
		</dl>
	)
}

const spokenKeys: Record<string, string> = {
	'?': 'question mark',
	'/': 'slash',
	',': 'comma',
	'.': 'period',
	'<': 'less than',
	'>': 'greater than',
	'+': 'plus',
	'=': 'equals',
	'-': 'minus',
	_: 'underscore',
	'[': 'left bracket',
	']': 'right bracket',
}

/** One shortcut as keycaps, with the spoken form for screen readers. */
function Combo({ hotkey }: { hotkey: ShortcutRow['keys'][number] }) {
	const formatForDisplay = useFormatForDisplay()
	const parts = formatForDisplay(hotkey, { parts: true })
	if (typeof parts === 'string' || parts.length === 0) return null
	const steps: Array<Array<string>> = parts.every(
		(part) => typeof part === 'string',
	)
		? [parts]
		: parts.filter((part) => typeof part !== 'string')
	const spoken = formatForDisplay(hotkey, {
		useSymbols: false,
		separatorToken: ' ',
		sequenceSeparator: ' then ',
		keyLabels: spokenKeys,
	})
	return (
		<span
			{...css({
				'--display': 'inline-flex',
				'--align-items': 'center',
				'--gap': spacing.xs,
			})}
		>
			<span {...css(visuallyHiddenCss)}>{spoken}</span>
			{steps.map((step, index) => (
				<span
					key={index}
					aria-hidden="true"
					{...css({
						'--display': 'inline-flex',
						'--align-items': 'center',
						'--gap': spacing.xs,
					})}
				>
					{index > 0 ? <span className={separatorClass}>then</span> : null}
					{step.map((label, part) => (
						<kbd key={part} className={kbdClass}>
							{label}
						</kbd>
					))}
				</span>
			))}
		</span>
	)
}

const sectionTitleCss = {
	'--margin': 0,
	'--font-size': '12px',
	'--font-weight': 600,
	'--letter-spacing': '0.04em',
	'--text-transform': 'uppercase',
	'--color': colors.textMuted,
} as const

const detailsCss = {
	'--border-top': `1px solid ${colors.border}`,
	'--{&:last-of-type}_border-bottom': `1px solid ${colors.border}`,
	'--{&>summary::-webkit-details-marker}_display': 'none',
	'--{&[open]>summary_svg}_transform': 'rotate(90deg)',
} as const

const summaryCss = {
	'--list-style': 'none',
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': spacing.sm,
	'--min-height': '44px',
	'--cursor': 'pointer',
	'--font-weight': 600,
	'--font-size': '14px',
	'--border-radius': radius.sm,
	'--focus-visible_outline': `2px solid ${colors.primary}`,
	'--focus-visible_outline-offset': '2px',
} as const

const countCss = {
	'--margin-left': 'auto',
	'--color': colors.textMuted,
	'--font-weight': 400,
	'--font-size': '13px',
} as const

const [rowClass] = css.compose({
	'--display': 'flex',
	'--align-items': 'center',
	'--justify-content': 'space-between',
	'--gap': 'var(--space_md)',
	'--min-height': '36px',
	'--padding': 'var(--space_xs) 0',
	'--border-bottom': '1px solid var(--color_border-subtle)',
})()

const [keysClass] = css.compose({
	'--margin': 0,
	'--display': 'inline-flex',
	'--flex-wrap': 'wrap',
	'--align-items': 'center',
	'--justify-content': 'flex-end',
	'--gap': 'var(--space_sm)',
})()

const [keyGroupClass] = css.compose({
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
})()

const [separatorClass] = css.compose({
	'--color': 'var(--color_text-muted)',
	'--font-size': '12px',
})()

const footerCss = {
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--align-items': 'center',
	'--gap': spacing.md,
	'--font-size': '13px',
	'--color': colors.textMuted,
} as const

const [kbdClass] = css.compose({
	'--display': 'inline-grid',
	'--place-items': 'center',
	'--min-width': '24px',
	'--height': '24px',
	'--box-sizing': 'border-box',
	'--padding': '0 var(--space_sm)',
	'--font-family': 'var(--font_body)',
	'--font-size': '12px',
	'--font-weight': 600,
	'--line-height': 1,
	'--color': 'var(--color_text)',
	'--background': 'var(--color_surface)',
	'--border': '1px solid var(--color_border)',
	'--border-bottom-width': '2px',
	'--border-radius': '6px',
	'--font-variant-numeric': 'tabular-nums',
})()

const visuallyHiddenCss = {
	'--position': 'absolute',
	'--width': '1px',
	'--height': '1px',
	'--overflow': 'hidden',
	'--clip': 'rect(0 0 0 0)',
	'--white-space': 'nowrap',
} as const
