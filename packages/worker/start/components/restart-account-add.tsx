/** @jsxImportSource @emotion/react */
import { Button } from './button.tsx'

export function RestartAccountAdd(props: {
	visible: boolean
	disabled: boolean
	completed?: boolean
	onClick: () => void
}) {
	return (
		<Button
			type="button"
			variant={props.completed ? 'primary' : 'secondary'}
			size={props.completed ? 'lg' : 'md'}
			disabled={!props.visible || props.disabled}
			css={{ visibility: props.visible ? 'visible' : 'hidden' }}
			onClick={props.onClick}
		>
			{props.completed ? 'Continue to sign in' : 'Start again'}
		</Button>
	)
}
