import { css } from '@tokenami/css'
import { useCallback, type ComponentProps, type Ref } from 'react'
import { useFieldControl } from './field.tsx'
import { choiceControlCss } from '#universal/styles/style-primitives.ts'

const choiceControl = css(choiceControlCss)
const choiceCss = css.compose({ includes: [choiceControl] })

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
	const [className, style] = choiceCss(props)
	return (
		<input
			ref={mergeRefs(syncIndeterminate, ref)}
			type="checkbox"
			checked={checked === undefined ? undefined : checked === true}
			{...props}
			{...fieldProps}
			className={className}
			style={style}
		/>
	)
}

export type RadioProps = Omit<ComponentProps<'input'>, 'type'>

export function Radio(props: RadioProps) {
	const fieldProps = useFieldControl(props)
	const [className, style] = choiceCss(props)
	return (
		<input
			type="radio"
			{...props}
			{...fieldProps}
			className={className}
			style={style}
		/>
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
	const [className, style] = switchCss({ checked }, props)
	return (
		// oxlint-disable-next-line kody-custom/prefer-shared-button -- switch primitive owns its element and track style
		<button
			type="button"
			role={checked === 'mixed' ? 'checkbox' : 'switch'}
			aria-checked={checked}
			onClick={(event) => {
				onClick?.(event)
				if (!event.defaultPrevented) onCheckedChange(checked !== true)
			}}
			{...props}
			{...fieldProps}
			className={className}
			style={style}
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

const switchCss = css.compose({
	'--appearance': 'none',
	'--flex': 'none',
	'--width': '2.75rem',
	'--height': '1.55rem',
	'--padding': 0,
	// oxlint-disable-next-line kody-custom/no-raw-button-style -- a switch track is a pill by convention, not a button shape
	'--border-radius': 'var(--radius_full)',
	'--border': '1px solid var(--color_border)',
	'--background': 'var(--color_surface)',
	'--position': 'relative',
	'--cursor': 'pointer',
	'--transition': 'background-color 120ms ease, border-color 120ms ease',
	'--after_content': '""',
	'--after_position': 'absolute',
	'--after_top': '0.15rem',
	'--after_left': '0.15rem',
	'--after_width': '1.15rem',
	'--after_height': '1.15rem',
	'--after_border-radius': 'var(--radius_full)',
	'--after_background': 'var(--color_text-muted)',
	'--after_transition': 'transform 120ms ease, background-color 120ms ease',
	'--disabled_opacity': 0.55,
	'--disabled_cursor': 'not-allowed',
	'--reduce-motion_transition': 'none',
	'--reduce-motion_after_transition': 'none',
	variants: {
		checked: {
			true: {
				'--background': 'var(--color_primary-soft)',
				'--border-color': 'var(--color_primary)',
				'--after_transform': 'translateX(1.15rem)',
				'--after_background': 'var(--color_primary)',
			},
			mixed: {
				'--background':
					'linear-gradient(to right, var(--color_primary-soft) 50%, var(--color_surface) 50%)',
				'--border-color': 'var(--color_primary)',
				'--after_transform': 'translateX(0.575rem)',
				'--after_background': 'var(--color_primary)',
			},
		},
	},
})
