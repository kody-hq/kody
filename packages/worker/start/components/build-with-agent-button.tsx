/** @jsxImportSource @emotion/react */
import { publicAsset } from '../public-assets.ts'
import { CopyTextButton } from './copy-text-button.tsx'
import { buildWithAgentPrompt } from '#universal/build-with-agent.ts'
import { spacing } from '#universal/styles/tokens.ts'

export function BuildWithAgentButton({
	business,
	label = 'Build with your agent',
	variant = 'ghost',
	onboardingPage,
	icons = true,
}: {
	business?: boolean
	label?: string
	variant?: 'ghost' | 'pill'
	/** False keeps the prompt agent-led, with no `/onboarding` link. */
	onboardingPage?: boolean
	/** False drops the agent marks beside the label. */
	icons?: boolean
}) {
	return (
		<CopyTextButton
			variant={variant}
			value={buildWithAgentPrompt({ business, onboardingPage })}
			ariaLabel={
				label === 'Copy setup prompt' ? label : `${label}, copy setup prompt`
			}
			copiedLabel="Copied! Paste into your agent"
			idleLabel={
				icons ? (
					<span
						css={{
							display: 'flex',
							alignItems: 'center',
							gap: spacing.sm,
						}}
					>
						<span
							aria-hidden="true"
							css={{ display: 'inline-flex', gap: spacing.xs }}
						>
							{['claudecode', 'codex', 'cursor'].map((icon) => (
								<img
									key={icon}
									src={publicAsset(`/images/icons/${icon}.svg`)}
									alt=""
									width={16}
									height={16}
									css={{
										display: 'block',
										background: '#fff',
										borderRadius: '3px',
										padding: '1.5px',
									}}
								/>
							))}
						</span>
						{label}
					</span>
				) : (
					label
				)
			}
		/>
	)
}
