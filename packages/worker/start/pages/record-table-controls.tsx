import { visuallyHiddenClass } from '#universal/styles/style-primitives.ts'
import { css, type TokenamiProperties } from '@tokenami/css'
import {
	Children,
	isValidElement,
	useId,
	useRef,
	useState,
	type ReactNode,
} from 'react'
import { Combobox } from '../components/combobox.tsx'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { Input } from '../components/input.tsx'

type Slot = ReactNode

/*
 * Toolbar controls. These came out of a sidebar that stacked a visible label
 * over each field and spent ~230px of height on three of them; on one row
 * they cost 48px, so the label becomes the control's accessible name.
 */

/** Keep typing immediate while the owning navigation commits its search value. */
export function RecordTableSearch(props: {
	label: string
	variant?: 'plain'
	placeholder: string
	value: string
	onInput: (value: string) => void | Promise<void>
	disabled?: boolean
}) {
	const [draft, setDraft] = useState<string | null>(null)
	const edit = useRef(0)
	function update(value: string) {
		if (props.disabled) return
		const submitted = ++edit.current
		setDraft(value)
		const settled = () => {
			if (edit.current === submitted) setDraft(null)
		}
		try {
			const pending = props.onInput(value)
			if (pending) void pending.then(settled, settled)
			else settled()
		} catch (error) {
			settled()
			throw error
		}
	}
	return (
		<Input
			type="text"
			role="searchbox"
			inputMode="search"
			autoComplete="off"
			autoCorrect="off"
			spellCheck={false}
			disabled={props.disabled}
			value={draft ?? props.value}
			placeholder={props.placeholder}
			aria-label={props.label}
			onChange={(event) => update(event.currentTarget.value)}
			{...css(
				{
					'--appearance': 'none',
					'--flex': '1 1 12rem',
					'--min-width': '7rem',
					'--width': 'auto',
				},
				props.variant === 'plain'
					? {
							'--background': 'transparent',
							'--border': '0',
							'--border-radius': '0',
							'--box-shadow': 'none',
							'--outline': 'none',
							'--padding': `${spacing.xs} ${spacing.sm}`,
							'--min-height': '28px',
							'--font-size': '13px',
							'--focus-visible_box-shadow': `inset 0 -1px ${colors.primary}`,
						}
					: {},
			)}
		/>
	)
}

export function RecordTableSelect(props: {
	label: string
	value: string
	onChange: (value: string) => void
	onOpenChange?: (open: boolean) => void
	optionsStatus?: string
	children: Slot
}) {
	const id = useId()
	const options = Children.toArray(props.children).flatMap((child) => {
		if (!isValidElement<{ value: string; children: ReactNode }>(child))
			return []
		return [
			{
				id: child.props.value,
				label: Children.toArray(child.props.children).join(''),
			},
		]
	})
	return (
		<div
			{...css({
				'--width': `${Math.min(24, Math.max(12, ...options.map((option) => option.label.length))) + 3}ch`,
				'--flex': 'none',
				'--container-620_flex': '1 1 8rem',
			})}
		>
			<Combobox
				id={id}
				label={props.label}
				hideLabel
				value={props.value}
				placeholder={options.find((option) => option.id === '')?.label}
				options={options}
				onChange={props.onChange}
				onOpenChange={props.onOpenChange}
				optionsStatus={props.optionsStatus}
			/>
		</div>
	)
}

/**
 * One-line cell text with an ellipsis. A table cell will not shrink below its
 * content, so the clamp has to live on a block inside it — and the width is
 * `min(…, 100%)` because below 620px that block sits in a card that can be
 * narrower than the clamp itself.
 */
export function recordCellClamp(ch: number) {
	return {
		'--display': 'block',
		'--min-width': '0',
		'--max-width': `min(${ch}ch, 100%)`,
		'--overflow': 'hidden',
		'--text-overflow': 'ellipsis',
		'--white-space': 'nowrap',
	}
}

/** Date/duration cell: one token, aligned figures, quieter than the name. */
export const recordStampCss: TokenamiProperties = {
	'--display': 'block',
	'--min-width': '0',
	'--max-width': '100%',
	'--overflow': 'hidden',
	'--text-overflow': 'ellipsis',
	'--white-space': 'nowrap',
	'--font-variant-numeric': 'tabular-nums',
	'--color': colors.textMuted,
	'--font-size': '0.84rem',
}

/**
 * A boolean column reads as a mark you can scan down, not a word you have to
 * read on every row. The title carries the meaning for anyone who needs it.
 */
export function RecordDot(props: { active: boolean; title: string }) {
	return (
		<span
			title={props.title}
			{...css({
				'--display': 'inline-grid',
				'--place-content': 'center',
				'--width': '1.2rem',
				'--height': '1.2rem',
				'--border-radius': radius.full,
				'--border': `1px solid ${props.active ? colors.primary : colors.border}`,
				'--background-color': props.active ? colors.primarySoft : 'transparent',
				'--color': props.active ? colors.primaryText : colors.textMuted,
				'--font-size': '0.68rem',
			})}
		>
			<span aria-hidden="true">{props.active ? '●' : '–'}</span>
			<span className={visuallyHiddenClass}>{props.title}</span>
		</span>
	)
}

const chipCss: TokenamiProperties = {
	'--display': 'inline-block',
	'--padding': `0 ${spacing.sm}`,
	'--border-radius': radius.md,
	'--border': `1px solid ${colors.border}`,
	'--background-color': colors.surface,
	'--color': colors.textMuted,
	'--font-size': typography.fontSize.xs,
	'--line-height': '1.5rem',
	'--white-space': 'nowrap',
}

const activeChipCss: TokenamiProperties = css(chipCss, {
	'--border-color': colors.primary,
	'--color': colors.primaryText,
	'--background-color': colors.primarySoft,
}).style

/** Tags, roles, scopes — a short set of labels in one cell or one band field. */
export function RecordChips(props: {
	items: Array<string>
	active?: boolean
	empty?: string
	/** Show at most this many chips, then a "+N more" chip naming the rest in its title. */
	max?: number
}) {
	{
		if (props.items.length === 0) {
			return props.empty ? (
				<span {...css({ '--color': colors.textMuted })}>{props.empty}</span>
			) : null
		}
		const shown =
			props.max == null ? props.items : props.items.slice(0, props.max)
		const hidden = props.items.slice(shown.length)
		return (
			<span
				{...css({
					'--display': 'flex',
					'--gap': spacing.xs,
					'--flex-wrap': 'wrap',
					'--overflow': 'hidden',
				})}
			>
				{shown.map((item) => (
					<span key={item} {...css(props.active ? activeChipCss : chipCss)}>
						{item}
					</span>
				))}
				{hidden.length ? (
					<span {...css(chipCss)} title={hidden.join(', ')}>
						+{hidden.length} more
					</span>
				) : null}
			</span>
		)
	}
}
