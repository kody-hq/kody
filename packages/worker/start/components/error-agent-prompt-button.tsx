import { css } from '@tokenami/css'
import { CopyTextButton } from './copy-text-button.tsx'
import {
	ERROR_AGENT_PROMPT_IDLE_LABEL,
	ERROR_AGENT_PROMPT_TEST_ID,
} from '#universal/error-agent-prompt.ts'

type ErrorAgentPromptButtonProps = {
	prompt: string
	/** Optional hint above the button. */
	hint?: string
	variant?: 'primary' | 'secondary' | 'pill' | 'ghost' | 'chip'
	size?: 'md' | 'sm'
	class?: string
}

const [wrapClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_sm)',
	'--justify-items': 'start',
	'--margin-top': 'var(--space_md)',
})()

const [hintClass] = css.compose({
	'--margin': 0,
	'--font-size': '0.92rem',
	'--line-height': 1.45,
	'--max-width': '40rem',
})()

/**
 * Hydrated “Copy prompt for your agent” control. Always stamps
 * `data-error-agent-prompt` so the inventory guard can find it.
 */
export function ErrorAgentPromptButton(props: ErrorAgentPromptButtonProps) {
	return (
		<div
			data-error-agent-prompt=""
			data-testid={ERROR_AGENT_PROMPT_TEST_ID}
			className={wrapClass}
		>
			{props.hint ? <p className={hintClass}>{props.hint}</p> : null}
			<CopyTextButton
				value={props.prompt}
				idleLabel={ERROR_AGENT_PROMPT_IDLE_LABEL}
				variant={props.variant ?? 'secondary'}
				size={props.size}
				class={props.class}
				ariaLabel={ERROR_AGENT_PROMPT_IDLE_LABEL}
			/>
		</div>
	)
}
