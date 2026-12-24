/** @jsxImportSource @emotion/react */
import { useCallback, type ComponentProps, type Ref } from 'react'
import { useFieldControl } from './field.tsx'
import { colors, radius } from '#universal/styles/tokens.ts'
import { choiceControlCss } from '#universal/styles/style-primitives.ts'

export type CheckboxProps = Omit<
	ComponentProps<'input'>,
	'type' | 'checked'
> & {
	/** `'mixed'` shows the indeterminate state of a partly selected group. */
	checked?: boolean | 'mixed'
}

export function Checkbox({ checked, ref, ...props }: CheckboxProps) {
	const syncIndeterminate = useCallback(
		(node: HTMLInputElement | null) => {
			if (node) node.indeterminate = checked === 'mixed'
		},
		[checked],
	)
	const fieldProps = useFieldControl(props)
	return (
		<input
			ref={mergeRefs(syncIndeterminate, ref)}
			type="checkbox"
			css={choiceControlCss}
			checked={checked === undefined ? undefined : checked === true}
			{...props}
			{...fieldProps}
		/>
	)
}

export type RadioProps = Omit<ComponentProps<'input'>, 'type'>

export function Radio(props: RadioProps) {
	const fieldProps = useFieldControl(props)
	return (
		<input type="radio" css={choiceControlCss} {...props} {...fieldProps} />
	)
}

export type SwitchProps = Omit<
	ComponentProps<'button'>,
	'role' | 'type' | 'onChange' | 'value'
> & {
	/** `mixed` marks a group switch where only some of its items are on. */
	checked: boolean | 'mixed'
	onCheckedChange: (checked: boolean) => void
}

/**
 * On/off toggle that applies immediately. Renders `role="switch"` on a
 * button, so Space and Enter toggle it. A `mixed` switch renders
 * `role="checkbox"` with `aria-checked="mixed"` (the switch role has no
 * mixed state), a centered thumb, and a half-filled track; activating it
 * turns everything on. Give it an accessible name with `aria-label`,
 * `aria-labelledby`, or a `Field` label.
 */
export function Switch({
	checked,
	onCheckedChange,
	onClick,
	...props
}: SwitchProps) {
	const fieldProps = useFieldControl(props)
	return (
		// oxlint-disable-next-line kody-custom/prefer-shared-button -- switch primitive owns its element and track style
		<button
			type="button"
			role={checked === 'mixed' ? 'checkbox' : 'switch'}
			aria-checked={checked}
			css={switchCss}
			onClick={(event) => {
				onClick?.(event)
				if (!event.defaultPrevented) onCheckedChange(checked !== true)
			}}
			{...props}
			{...fieldProps}
		/>
	)
}

function mergeRefs<T>(...refs: Array<Ref<T> | undefined>) {
	return (value: T | null) => {
		for (const ref of refs) {
			if (typeof ref === 'function') ref(value)
			else if (ref) ref.current = value
		}
	}
}

const switchCss = {
	appearance: 'none' as const,
	flex: 'none',
	width: '2.75rem',
	height: '1.55rem',
	padding: 0,
	// oxlint-disable-next-line kody-custom/no-raw-button-style -- a switch track is a pill by convention, not a button shape
	borderRadius: radius.full,
	border: `1px solid ${colors.border}`,
	background: colors.surface,
	position: 'relative' as const,
	cursor: 'pointer',
	transition: 'background-color 120ms ease, border-color 120ms ease',
	// The track is 25px tall. On touch, an invisible box around it takes the
	// tap, so the hit area is 44px without changing how the switch looks.
	'@media (pointer: coarse)': {
		'&::before': {
			content: '""',
			position: 'absolute' as const,
			inset: '-0.6rem -0.125rem',
		},
	},
	'&::after': {
		content: '""',
		position: 'absolute' as const,
		top: '0.15rem',
		left: '0.15rem',
		width: '1.15rem',
		height: '1.15rem',
		borderRadius: radius.full,
		background: colors.textMuted,
		transition: 'transform 120ms ease, background-color 120ms ease',
	},
	'&[aria-checked="true"]': {
		background: colors.primarySoft,
		borderColor: colors.primary,
	},
	'&[aria-checked="true"]::after': {
		transform: 'translateX(1.15rem)',
		background: colors.primary,
	},
	'&[aria-checked="mixed"]': {
		borderColor: colors.primary,
		background: `linear-gradient(to right, ${colors.primarySoft} 50%, ${colors.surface} 50%)`,
	},
	'&[aria-checked="mixed"]::after': {
		transform: 'translateX(0.575rem)',
		background: colors.primary,
	},
	'&:disabled': {
		opacity: 0.55,
		cursor: 'not-allowed',
	},
	'@media (prefers-reduced-motion: reduce)': {
		transition: 'none',
		'&::after': { transition: 'none' },
	},
}
