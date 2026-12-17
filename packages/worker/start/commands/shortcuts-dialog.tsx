/** @jsxImportSource @emotion/react */
import { stackCss } from '../components/layout.tsx'
import { useState } from 'react'
import {
	HotkeysProvider,
	useAppHotkeyList,
	useFormatForDisplay,
	useHotkey,
	useHotkeyScopesState,
} from '@tanstack/react-hotkeys'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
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
					<section aria-labelledby="shortcuts-global" css={stackCss('xs')}>
						<h3 id="shortcuts-global" css={sectionTitleCss}>
							Global
						</h3>
						<Rows rows={global} columns />
					</section>
					<section aria-label="Shortcuts by context">
						{sections.map((section) => (
							<ContextSection key={section.id} section={section} />
						))}
					</section>
					<div css={footerCss}>
						<span>
							Shortcuts pause while you type in a text field.{' '}
							<Combo hotkey="Escape" /> closes.
						</span>
						<span css={{ flex: 1 }} />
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
			css={detailsCss}
		>
			<summary css={summaryCss}>
				<svg
					aria-hidden="true"
					width="12"
					height="12"
					viewBox="0 0 16 16"
					fill="currentColor"
					css={{ color: colors.textMuted, transition: 'transform 120ms' }}
				>
					<path d="M5 3l6 5-6 5z" />
				</svg>
				{section.title}
				<span css={countCss}>
					{section.current ? 'On this page, ' : ''}
					{section.rows.length}{' '}
					{section.rows.length === 1 ? 'shortcut' : 'shortcuts'}
				</span>
			</summary>
			<div css={{ paddingBottom: spacing.md }}>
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
			css={{
				margin: 0,
				display: 'grid',
				gridTemplateColumns: columns
					? 'repeat(auto-fill, minmax(min(240px, 100%), 1fr))'
					: '1fr',
				columnGap: spacing.lg,
			}}
		>
			{rows.map((row) => (
				<div key={row.action} css={rowCss}>
					<dt css={{ fontSize: 14 }}>{row.action}</dt>
					<dd css={keysCss}>
						{(row.range && row.keys.length > 2
							? [row.keys[0]!, row.keys.at(-1)!]
							: row.keys
						).map((hotkey, index) => (
							<span key={index} css={keyGroupCss}>
								{index > 0 ? (
									<span css={separatorCss}>{row.range ? 'to' : 'or'}</span>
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
			css={{ display: 'inline-flex', alignItems: 'center', gap: spacing.xs }}
		>
			<span css={visuallyHiddenCss}>{spoken}</span>
			{steps.map((step, index) => (
				<span
					key={index}
					aria-hidden="true"
					css={{
						display: 'inline-flex',
						alignItems: 'center',
						gap: spacing.xs,
					}}
				>
					{index > 0 ? <span css={separatorCss}>then</span> : null}
					{step.map((label, part) => (
						<kbd key={part} css={kbdCss}>
							{label}
						</kbd>
					))}
				</span>
			))}
		</span>
	)
}

const sectionTitleCss = {
	margin: 0,
	fontSize: 12,
	fontWeight: 600,
	letterSpacing: '0.04em',
	textTransform: 'uppercase',
	color: colors.textMuted,
} as const

const detailsCss = {
	borderTop: `1px solid ${colors.border}`,
	'&:last-of-type': { borderBottom: `1px solid ${colors.border}` },
	'& > summary::-webkit-details-marker': { display: 'none' },
	'&[open] > summary svg': { transform: 'rotate(90deg)' },
} as const

const summaryCss = {
	listStyle: 'none',
	display: 'flex',
	alignItems: 'center',
	gap: spacing.sm,
	minHeight: 44,
	cursor: 'pointer',
	fontWeight: 600,
	fontSize: 14,
	borderRadius: radius.sm,
	'&:focus-visible': {
		outline: `2px solid ${colors.primary}`,
		outlineOffset: 2,
	},
} as const

const countCss = {
	marginLeft: 'auto',
	color: colors.textMuted,
	fontWeight: 400,
	fontSize: 13,
} as const

const rowCss = {
	display: 'flex',
	alignItems: 'center',
	justifyContent: 'space-between',
	gap: spacing.md,
	minHeight: 36,
	padding: `${spacing.xs} 0`,
	borderBottom: `1px solid ${colors.borderSubtle}`,
} as const

const keysCss = {
	margin: 0,
	display: 'inline-flex',
	flexWrap: 'wrap',
	alignItems: 'center',
	justifyContent: 'flex-end',
	gap: spacing.sm,
} as const

const keyGroupCss = {
	display: 'inline-flex',
	alignItems: 'center',
	gap: spacing.sm,
} as const

const separatorCss = { color: colors.textMuted, fontSize: 12 } as const

const footerCss = {
	display: 'flex',
	flexWrap: 'wrap',
	alignItems: 'center',
	gap: spacing.md,
	fontSize: 13,
	color: colors.textMuted,
} as const

const kbdCss = {
	display: 'inline-grid',
	placeItems: 'center',
	minWidth: 24,
	height: 24,
	boxSizing: 'border-box',
	padding: `0 ${spacing.sm}`,
	fontFamily: typography.fontFamily,
	fontSize: 12,
	fontWeight: 600,
	lineHeight: 1,
	color: colors.text,
	background: colors.surface,
	border: `1px solid ${colors.border}`,
	borderBottomWidth: 2,
	borderRadius: 6,
	fontVariantNumeric: 'tabular-nums',
} as const

const visuallyHiddenCss = {
	position: 'absolute',
	width: 1,
	height: 1,
	overflow: 'hidden',
	clip: 'rect(0 0 0 0)',
	whiteSpace: 'nowrap',
} as const
