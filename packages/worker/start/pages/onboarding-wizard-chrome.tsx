import { css, type TokenamiProperties } from '@tokenami/css'
import { Button } from '../components/button.tsx'

import { type CSSProperties, useState } from 'react'
import { SiteLink } from '../components/site-link.tsx'

import {
	onboardingExplorePackagesLabel,
	onboardingWizardSteps,
	type OnboardingWizardStepNumber,
} from '#universal/onboarding-process.ts'

import { renderIcon } from '../components/icon.tsx'
import {
	colors,
	radius,
	transitions,
	typography,
	spacing,
} from '#universal/styles/tokens.ts'
import {
	inlineSpinnerCss,
	visuallyHiddenCss,
} from '#universal/styles/style-primitives.ts'

export type OnboardingCelebrationState = {
	seenIncomplete: boolean
	celebrated: boolean
}

/**
 * Confetti arms only after this visit has seen the last step unfinished.
 * Loading a wizard that is already finished stays quiet.
 */
function reduceOnboardingCelebration(
	state: OnboardingCelebrationState,
	lastStepComplete: boolean,
): OnboardingCelebrationState {
	if (!lastStepComplete) {
		return { seenIncomplete: true, celebrated: state.celebrated }
	}
	if (state.seenIncomplete && !state.celebrated) {
		return { seenIncomplete: true, celebrated: true }
	}
	return state
}

function stepIsComplete(
	step: OnboardingWizardStepNumber,
	flags: {
		hasMcpClient: boolean
		accessWin: boolean
		hasSecondMcpClient: boolean
	},
) {
	switch (step) {
		case 1:
			return flags.hasMcpClient
		case 2:
			return flags.accessWin
		case 3:
			return flags.hasSecondMcpClient
		default: {
			const exhaustive: never = step
			return exhaustive
		}
	}
}

function stepsRemainingLabel(completeCount: number, total: number) {
	const remaining = total - completeCount
	if (remaining <= 0) return 'All steps complete'
	if (remaining === 1) return '1 step left'
	return `${remaining} steps left`
}

type StepVisualState = 'complete' | 'current' | 'upcoming'

function stepVisualState(complete: boolean, active: boolean): StepVisualState {
	if (complete) return 'complete'
	if (active) return 'current'
	return 'upcoming'
}

export function WizardStepsNav(props: {
	activeStep: OnboardingWizardStepNumber
	hasMcpClient: boolean
	accessWin: boolean
	hasSecondMcpClient: boolean
	stepHref: (step: OnboardingWizardStepNumber) => string
}) {
	const [previousCelebration, setCelebration] =
		useState<OnboardingCelebrationState>({
			seenIncomplete: false,
			celebrated: false,
		})
	const flags = {
		hasMcpClient: props.hasMcpClient,
		accessWin: props.accessWin,
		hasSecondMcpClient: props.hasSecondMcpClient,
	}
	const celebration = reduceOnboardingCelebration(
		previousCelebration,
		flags.hasSecondMcpClient,
	)
	if (
		celebration.seenIncomplete !== previousCelebration.seenIncomplete ||
		celebration.celebrated !== previousCelebration.celebrated
	)
		setCelebration(celebration)
	const steps = onboardingWizardSteps.map((step) => ({
		...step,
		complete: stepIsComplete(step.number, flags),
	}))
	const completeCount = steps.filter((step) => step.complete).length
	return (
		<nav
			id="onboarding-steps-nav"
			aria-label="Onboarding steps"
			data-testid="onboarding-stepper"
			{...css(wizardStepsCss)}
		>
			<p
				role="status"
				data-testid="onboarding-steps-progress"
				{...css(stepsProgressCss)}
			>
				{stepsRemainingLabel(completeCount, steps.length)}
			</p>
			<ol {...css(stepperListCss)}>
				{steps.map((step, index) => {
					const state = stepVisualState(
						step.complete,
						props.activeStep === step.number,
					)
					const previousComplete = steps[index - 1]?.complete === true
					return (
						<li key={step.number} className={stepItemClass}>
							{index > 0 ? (
								<span
									aria-hidden="true"
									data-step-connector={previousComplete ? 'filled' : 'open'}
									className={stepConnectorClass}
								/>
							) : null}
							<SiteLink
								href={props.stepHref(step.number)}
								aria-current={
									props.activeStep === step.number ? 'step' : undefined
								}
								data-testid={`onboarding-step-${step.number}`}
								data-step-state={state}
								resetScroll={false}
								className={stepLinkClass}
							>
								<span
									data-step-marker
									aria-hidden={step.complete ? 'true' : undefined}
									{...css(markerCssFor(state))}
								>
									{step.complete
										? renderIcon('check', { size: '14' })
										: step.number}
								</span>
								{step.complete ? (
									<span {...css(visuallyHiddenCss)}>{step.number}</span>
								) : null}
								<span data-step-label>{step.label}</span>
								{step.complete ? (
									<span {...css(visuallyHiddenCss)}>Complete</span>
								) : null}
							</SiteLink>
						</li>
					)
				})}
			</ol>
			{celebration.celebrated ? (
				<div
					aria-hidden="true"
					data-testid="onboarding-stepper-confetti"
					{...css(confettiHostCss)}
				>
					{confettiBits.map((bit, index) => (
						<span
							key={index}
							{...css(confettiBitCss, {
								'---confetti-x': bit.x,
								'---confetti-y': bit.y,
								'---confetti-delay': bit.delay,
								'---confetti-color': bit.color,
							} as CSSProperties)}
						/>
					))}
				</div>
			) : null}
		</nav>
	)
}

/* Linear track: equal columns, a connector from one marker's center to the
   next, filled once the earlier step is done. */
const wizardStepsCss = {
	'--position': 'relative',
	'--margin-top': `clamp(${spacing.xl}, 5vw, ${spacing['2xl']})`,
	'--display': 'grid',
	'--gap': spacing.md,
} satisfies TokenamiProperties

const stepsProgressCss = {
	'--margin': 0,
	'--font': `650 0.84rem/1.2 ${typography.fontFamilyBody}`,
	'--color': colors.textMuted,
} satisfies TokenamiProperties

const stepperListCss = {
	'--display': 'flex',
	'--list-style': 'none',
	'--margin': 0,
	'--padding': 0,
} satisfies TokenamiProperties

const [stepItemClass] = css.compose({
	'--position': 'relative',
	'--flex': '1 1 0',
	'--min-width': '0',
	'--display': 'flex',
	'--justify-content': 'center',
})()

const [stepConnectorClass] = css.compose({
	'--position': 'absolute',
	'--z-index': 0,
	'--top': 'calc(0.875rem - 1px)',
	'--left': '-50%',
	'--width': '100%',
	'--height': '2px',
	'--background-color': 'var(--color_border)',
	'--{&[data-step-connector="filled"]}_background-color':
		'var(--color_primary)',
})()

const [stepLinkClass] = css.compose({
	'--position': 'relative',
	'--z-index': 1,
	'--display': 'flex',
	'--flex-direction': 'column',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
	'--min-width': '0',
	'--max-width': '11rem',
	'--font': '550 0.82rem/1.25 var(--font_body)',
	'--text-align': 'center',
	'--text-decoration': 'none',
	'--color': 'var(--color_text-muted)',
	'--border-radius': 'var(--radius_sm)',
	'--focus-visible_outline': '2px solid var(--color_primary)',
	'--focus-visible_outline-offset': '3px',
	'--{&[data-step-state="current"]}_color': 'var(--color_primary-text)',
	'--{&[data-step-state="current"]}_font-weight': 680,
	'--{&[data-step-state="complete"]}_color': 'var(--color_text)',
	'--{&[data-step-state="complete"]}_font-weight': 650,
	'--{&_[data-step-label]}_overflow-wrap': 'break-word',
	'--fine-pointer_hover_color': 'var(--color_text)',
})()

const stepMarkerCss = {
	'--display': 'grid',
	'--place-items': 'center',
	'--width': '1.75rem',
	'--height': '1.75rem',
	'--border-radius': '50%',
	'--border': `1.5px solid ${colors.border}`,
	'--background-color': colors.surface,
	'--color': colors.textMuted,
	'--font-weight': 760,
	'--line-height': 1,
} satisfies TokenamiProperties

const stepMarkerCurrentCss = css(stepMarkerCss, {
	'--border-color': colors.primary,
	'--background-color': `oklch(from ${colors.primary} l c h / 0.16)`,
	'--color': colors.primaryText,
}).style

/* Feedback (the check appearing) borrows the success-in pop. */
const wizardPopCss = {
	'--motion_animation': `success-in 200ms ${transitions.easeOut} both`,
} satisfies TokenamiProperties

const stepMarkerCompleteCss = css(
	stepMarkerCss,
	{
		'--background-color': colors.primary,
		'--border-color': colors.primary,
		'--color': colors.onPrimary,
	},
	wizardPopCss,
).style

function markerCssFor(state: StepVisualState) {
	switch (state) {
		case 'complete':
			return stepMarkerCompleteCss
		case 'current':
			return stepMarkerCurrentCss
		case 'upcoming':
			return stepMarkerCss
		default: {
			const exhaustive: never = state
			return exhaustive
		}
	}
}

const confettiBits: Array<{
	x: string
	y: string
	delay: string
	color: string
}> = [
	{ x: '-22px', y: '-34px', delay: '0ms', color: colors.primary },
	{ x: '8px', y: '-40px', delay: '40ms', color: colors.warning },
	{ x: '28px', y: '-22px', delay: '80ms', color: colors.primaryText },
	{ x: '-36px', y: '-12px', delay: '20ms', color: colors.warning },
	{ x: '18px', y: '-16px', delay: '110ms', color: colors.primary },
	{ x: '-8px', y: '-46px', delay: '60ms', color: colors.primaryText },
	{ x: '36px', y: '-36px', delay: '90ms', color: colors.warning },
	{ x: '-28px', y: '-40px', delay: '30ms', color: colors.primary },
]

const confettiHostCss = {
	'--position': 'absolute',
	'--right': '12%',
	'--top': '1.6rem',
	'--width': '0',
	'--height': '0',
	'--pointer-events': 'none',
} satisfies TokenamiProperties

const confettiBitCss = {
	'--position': 'absolute',
	'--left': '0',
	'--top': '0',
	'--width': '6px',
	'--height': '6px',
	'--border-radius': radius.full,
	'--background-color': 'var(---confetti-color)',
	'--opacity': 0,
	'--pointer-events': 'none',
	'--reduce-motion_display': 'none',
	'--motion_animation': `var(--anim_onboarding-confetti-burst) 900ms ${transitions.easeOutValue} forwards`,
	'--motion_animation-delay': 'var(---confetti-delay)',
} satisfies TokenamiProperties

export function WizardNavigation(props: {
	activeStep: OnboardingWizardStepNumber
	onSelectStep: (step: OnboardingWizardStepNumber) => void
	/** Optional overrides when a step owns custom Back/Next behavior. */
	onBack?: () => void
	onNext?: () => void
	confirmUnconnectedNext?: boolean
	skipLabel?: string
	onSkip?: () => void
	/**
	 * Shown in Next's slot after a plugin/install or copy-command click,
	 * while that client is still connecting. Absent until that click.
	 */
	connectWaitLabel?: string | null
	/**
	 * Last wizard step: never render a disabled Next. Explore packages is
	 * the only trailing action — copy lives in the step card.
	 */
	lastStep?: {
		exploreHref: string
	}
}) {
	const [confirmed, setConfirmed] = useState(false)
	const previousStep =
		props.activeStep > 1
			? ((props.activeStep - 1) as OnboardingWizardStepNumber)
			: null
	const lastStepNumber =
		onboardingWizardSteps[onboardingWizardSteps.length - 1]?.number
	const nextStep =
		lastStepNumber != null && props.activeStep < lastStepNumber
			? ((props.activeStep + 1) as OnboardingWizardStepNumber)
			: null
	const { onBack, onNext, onSkip, skipLabel, lastStep, connectWaitLabel } =
		props
	const requiresConnectionConfirmation = props.confirmUnconnectedNext === true
	const nextLabels =
		requiresConnectionConfirmation && confirmed
			? { full: 'Not connected, continue anyway?', terse: 'Continue?' }
			: { full: 'Next', terse: 'Next' }
	const advance = () => {
		if (onNext) return onNext()
		if (nextStep) props.onSelectStep(nextStep)
	}
	return (
		<footer {...css(wizardNavCss)}>
			<Button
				type="button"
				disabled={!onBack && previousStep == null}
				variant="secondary"
				size="lg"
				{...wizardBackButtonProps}
				onClick={() => {
					if (onBack) onBack()
					else if (previousStep) props.onSelectStep(previousStep)
				}}
			>
				Back
			</Button>
			<div {...css(wizardNavTrailingCss)}>
				{onSkip && skipLabel ? (
					<Button
						type="button"
						variant="secondary"
						size="lg"
						{...css(wizardSkipButtonCss)}
						onClick={onSkip}
						data-testid="onboarding-wizard-skip"
					>
						{skipLabel}
					</Button>
				) : null}
				{connectWaitLabel ? (
					<div
						role="status"
						data-testid="onboarding-connect-wait"
						{...css(wizardConnectWaitCss)}
					>
						<span {...connectStatusSpinnerProps} aria-hidden="true" />
						<span {...css(visuallyHiddenCss)}>{connectWaitLabel}</span>
					</div>
				) : lastStep ? (
					<Button
						href={lastStep.exploreHref}
						data-testid="onboarding-wizard-explore-packages"
						variant="secondary"
						size="lg"
						{...css(wizardExploreLinkCss)}
					>
						{onboardingExplorePackagesLabel}
					</Button>
				) : (
					<Button
						type="button"
						disabled={!onNext && nextStep == null}
						aria-label={nextLabels.full}
						variant="primary"
						size="lg"
						{...wizardNextButtonProps}
						onBlur={() => setConfirmed(false)}
						onClick={() => {
							if (requiresConnectionConfirmation && !confirmed)
								setConfirmed(true)
							else {
								setConfirmed(false)
								advance()
							}
						}}
						data-testid="onboarding-wizard-next"
					>
						<span data-next-label="full" {...css(wizardNextLabelFullCss)}>
							{nextLabels.full}
						</span>
						<span data-next-label="terse" {...css(wizardNextLabelTerseCss)}>
							{nextLabels.terse}
						</span>
					</Button>
				)}
			</div>
		</footer>
	)
}

export function connectStatusContent(input: {
	connected: boolean
	connectedLabel: string
	waitingLabel: string
}) {
	// Return an array (no inter-element whitespace text nodes) so flex height
	// stays identical across sibling pills.
	if (input.connected) {
		return [
			<span key="check" {...connectCheckProps} aria-hidden="true">
				{connectedCheckIcon()}
			</span>,
			<strong key="label">{input.connectedLabel}</strong>,
		]
	}
	return [
		<span key="spinner" {...connectStatusSpinnerProps} aria-hidden="true" />,
		<strong key="label">{input.waitingLabel}</strong>,
	]
}

function connectedCheckIcon() {
	return renderIcon('check', { size: '14' })
}

/* Connection status pill: dashed while the product polls for the grant,
   solid once the agent lands. Height is locked to the check/spinner so
   sibling pills stay the same size. */
export const connectStatusCss = {
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--gap': spacing.sm,
	'--width': 'fit-content',
	'--max-width': '100%',
	'--box-sizing': 'border-box',
	'--color': colors.primaryText,
	'--background-color': `oklch(from ${colors.primary} l c h / 0.08)`,
	'--border': `1.5px dashed oklch(from ${colors.primary} l c h / 0.45)`,
	'--border-radius': '999px',
	'--padding': `${spacing.xs} ${spacing.md} ${spacing.xs} ${spacing.sm}`,
	'--line-height': 1,
	'--{&[data-connected]}_border-style': 'solid',
	'--{&_strong}_line-height': 1.2,
	'--{&_strong}_font-weight': 700,
} satisfies TokenamiProperties

const connectCheckProps = css(
	{
		'--flex': 'none',
		'--display': 'grid',
		'--place-items': 'center',
		'--box-sizing': 'border-box',
		'--width': '1.5rem',
		'--height': '1.5rem',
		'--border-radius': '50%',
		'--background-color': colors.primary,
		'--color': colors.onPrimary,
		'--font-weight': 760,
		'--line-height': 1,
	},
	wizardPopCss,
)

/** Match the check circle so waiting/connected pills share one height. */
const connectStatusSpinnerProps = css(inlineSpinnerCss, {
	'--width': '1.5rem',
	'--height': '1.5rem',
})

/* The footer is the container. A named query can shorten Next without the
   button measuring its own label. */
const wizardNavContainerName = 'wizardNav'

/* Back / Next: the wizard's only fixed geography, so it never moves. */
const wizardNavCss = {
	'--display': 'flex',
	'--justify-content': 'space-between',
	'--gap': spacing.md,
	'--margin-top': spacing.xs,
	'--padding-top': spacing.md,
	'--border-top': `1px solid ${colors.border}`,
	'--container-type': 'inline-size',
	'--container-name': wizardNavContainerName,
} satisfies TokenamiProperties

const wizardNextLabelFullCss = {
	'--wizard-narrow_display': 'none',
} satisfies TokenamiProperties

const wizardNextLabelTerseCss = {
	'--display': 'none',
	'--wizard-narrow_display': 'inline',
} satisfies TokenamiProperties

const wizardNavTrailingCss = {
	'--display': 'flex',
	'--justify-content': 'flex-end',
	'--flex-wrap': 'wrap',
	'--gap': spacing.sm,
} satisfies TokenamiProperties

const wizardSkipButtonCss = {
	'--min-width': '6.5rem',
} satisfies TokenamiProperties

const wizardButtonDisabledCss = {
	'--disabled_opacity': 0.45,
	'--disabled_cursor': 'not-allowed',
	'--disabled_transform': 'none',
	'--disabled_box-shadow': 'none',
} satisfies TokenamiProperties

const wizardNextButtonProps = css(
	{
		'--min-width': '6.5rem',
	},
	wizardButtonDisabledCss,
)

/* Same slot as Next, but it is a status, not a button. The tinted ring
   keeps it from looking pressable. */
const wizardConnectWaitCss = {
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--justify-content': 'center',
	'--box-sizing': 'border-box',
	'--min-width': '6.5rem',
	'--padding': `${spacing.md} ${spacing.lg}`,
	'--border-radius': radius.full,
	'--background-color': `oklch(from ${colors.primary} l c h / 0.08)`,
	'--color': colors.primaryText,
	'--box-shadow': `inset 0 0 0 1.5px oklch(from ${colors.primary} l c h / 0.45)`,
	'--cursor': 'progress',
} satisfies TokenamiProperties

const wizardExploreLinkCss = {
	'--min-width': '6.5rem',
} satisfies TokenamiProperties

const wizardBackButtonProps = css(
	{
		'--min-width': '6.5rem',
	},
	wizardButtonDisabledCss,
	{
		'--disabled_box-shadow': `inset 0 0 0 1.5px ${colors.border}`,
	},
)
