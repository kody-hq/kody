/** @jsxImportSource @emotion/react */
import { CopyTextButton } from './copy-text-button.tsx'
import {
	ERROR_AGENT_PROMPT_IDLE_LABEL,
	ERROR_AGENT_PROMPT_TEST_ID,
} from '#universal/error-agent-prompt.ts'
import { spacing } from '#universal/styles/tokens.ts'

type ErrorAgentPromptButtonProps = {
	prompt: string
	variant?: 'primary' | 'secondary' | 'pill' | 'ghost' | 'chip'
}

const wrapCss = {
	display: 'grid',
	gap: spacing.sm,
	justifyItems: 'start' as const,
	marginTop: spacing.md,
}

/**
 * Hydrated “Copy prompt for your agent” control. Always stamps
 * `data-error-agent-prompt` so the inventory guard can find it.
 */
export function ErrorAgentPromptButton(props: ErrorAgentPromptButtonProps) {
	return (
		<div
			data-error-agent-prompt=""
			data-testid={ERROR_AGENT_PROMPT_TEST_ID}
			css={wrapCss}
		>
			<CopyTextButton
				value={props.prompt}
				idleLabel={ERROR_AGENT_PROMPT_IDLE_LABEL}
				variant={props.variant ?? 'secondary'}
				ariaLabel={ERROR_AGENT_PROMPT_IDLE_LABEL}
			/>
		</div>
	)
}
