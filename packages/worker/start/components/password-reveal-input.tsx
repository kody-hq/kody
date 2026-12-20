import { css } from '@tokenami/css'
import { Button } from './button.tsx'
import { Input, type InputProps } from './input.tsx'
import { useState } from 'react'
import { spacing } from '#universal/styles/tokens.ts'

const passwordInput = css.compose({
	'--padding-right': 'calc(var(--space_2xl) + var(--space_lg))',
})

type PasswordRevealInputProps = Omit<InputProps, 'type'> & {
	revealNoun?: string
	revealed?: boolean
	onRevealedChange?: (revealed: boolean) => void
}

export function PasswordRevealInput({
	revealNoun = 'password',
	revealed: controlled,
	onRevealedChange,
	...props
}: PasswordRevealInputProps) {
	const [internal, setInternal] = useState(false)
	const [className, style] = passwordInput(props)
	const revealed = controlled ?? internal
	const label = `${revealed ? 'Hide' : 'Show'} ${revealNoun}`
	return (
		<div
			{...css({
				'--position': 'relative',
				'--display': 'flex',
				'--align-items': 'center',
				'--width': '100%',
				'--min-width': '0',
			})}
		>
			<Input
				type={revealed ? 'text' : 'password'}
				autoCorrect="off"
				spellCheck={false}
				autoCapitalize="off"
				{...props}
				className={className}
				style={style}
			/>
			<Button
				variant="ghost"
				size="xs"
				type="button"
				aria-label={label}
				aria-pressed={revealed}
				title={label}
				{...css({
					'--position': 'absolute',
					'--right': spacing.sm,
					'--inset-block': '0',
					'--margin-block': 'auto',
					'--height': 'fit-content',
					'--width': '3.5rem',
				})}
				onClick={() => {
					onRevealedChange?.(!revealed)
					if (controlled === undefined) setInternal(!revealed)
				}}
			>
				{revealed ? 'Hide' : 'Show'}
			</Button>
		</div>
	)
}
