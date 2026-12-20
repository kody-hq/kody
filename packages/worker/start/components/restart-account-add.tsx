import { css } from '@tokenami/css'
import { Button } from './button.tsx'

export function RestartAccountAdd(props: {
	visible: boolean
	disabled: boolean
	onClick: () => void
}) {
	return (
		<Button
			type="button"
			variant="secondary"
			size="md"
			disabled={!props.visible || props.disabled}
			{...css({ '--visibility': props.visible ? 'visible' : 'hidden' })}
			onClick={props.onClick}
		>
			Start again
		</Button>
	)
}
