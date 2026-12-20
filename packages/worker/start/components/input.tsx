import {
	createContext,
	use,
	type ComponentProps,
	type HTMLInputTypeAttribute,
} from 'react'
import { useFieldControl } from './field.tsx'
import {
	fieldControl,
	inputGroup,
	inputAddon,
	type FieldControlStyleOptions,
} from './field-control-styles.ts'

type TextInputType = Exclude<
	HTMLInputTypeAttribute,
	| 'checkbox'
	| 'radio'
	| 'hidden'
	| 'file'
	| 'range'
	| 'color'
	| 'button'
	| 'submit'
	| 'reset'
	| 'image'
>

export type InputProps = Omit<ComponentProps<'input'>, 'size' | 'type'> &
	FieldControlStyleOptions & { type?: TextInputType }

/** Text-like input. Inside an `InputGroup`, the group supplies field styles. */
export function Input({
	size = 'md',
	background = 'surface',
	...props
}: InputProps) {
	const fieldProps = useFieldControl(props)
	const group = use(InputGroupContext)
	const [className, style] = fieldControl(
		group ? { ...group, kind: 'grouped' } : { size, background },
		props,
	)
	return (
		<input
			data-field-ring
			{...props}
			className={className}
			style={style}
			{...fieldProps}
		/>
	)
}

const InputGroupContext = createContext<FieldControlStyleOptions | null>(null)

export type InputGroupProps = ComponentProps<'span'> & FieldControlStyleOptions

/**
 * Visual wrapper for an `InputAddon` and an `Input`. The wrapper owns the
 * border, background, and focus ring; set `size` and `background` here.
 */
export function InputGroup({
	size = 'md',
	background = 'surface',
	...props
}: InputGroupProps) {
	const [className, style] = inputGroup({ size, background }, props)
	return (
		<InputGroupContext value={{ size, background }}>
			<span {...props} className={className} style={style} />
		</InputGroupContext>
	)
}

/** Static text at the start of an `InputGroup`, such as `kody.codes/@`. */
export function InputAddon(props: ComponentProps<'span'>) {
	const group = use(InputGroupContext)
	const [className, style] = inputAddon(
		group ?? { size: 'md', background: 'surface' },
		props,
	)
	return <span {...props} className={className} style={style} />
}

export type TextareaProps = ComponentProps<'textarea'> &
	FieldControlStyleOptions

export function Textarea({
	size = 'md',
	background = 'surface',
	...props
}: TextareaProps) {
	const fieldProps = useFieldControl(props)
	const [className, style] = fieldControl(
		{ size, background, kind: 'textarea' },
		props,
	)
	return (
		<textarea
			data-field-ring
			{...props}
			className={className}
			style={style}
			{...fieldProps}
		/>
	)
}

export type SelectProps = Omit<ComponentProps<'select'>, 'size'> &
	FieldControlStyleOptions

/** Native select with the field look. Never render an unstyled `<select>`. */
export function Select({
	size = 'md',
	background = 'surface',
	...props
}: SelectProps) {
	const fieldProps = useFieldControl(props)
	const [className, style] = fieldControl(
		{ size, background, kind: 'select' },
		props,
	)
	return (
		<select
			data-field-ring
			{...props}
			className={className}
			style={style}
			{...fieldProps}
		/>
	)
}
