import { css } from '@tokenami/css'
import { TextLink } from '../components/text-link.tsx'
import { stackCss } from '../components/layout.tsx'
import { createUiFeedback, type UiFeedback } from '#client/ui-feedback.ts'
import { updateExperiments } from '#start/server/account-mutations'
import { setExperiment } from '#start/server/experiment-opt-in'
import type { SelfServeExperimentState } from '#universal/feature-flags/experiments.ts'
import {
	fieldCss,
	fieldLabelCss,
	fieldDescriptionCss,
} from '#universal/styles/style-primitives.ts'
import type { AccountExperimentsLoaderData } from '#universal/loader-data.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import { usePageInvalidation } from '../page-invalidation.ts'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import {
	AccountManagementMessage,
	AccountManagementPanel,
	AccountManagementShell,
	AccountPageHeader,
} from './account-management-components.tsx'
import { Checkbox } from '../components/choice-controls.tsx'

export function AccountExperimentsPage({
	payload,
	currentHref,
}: {
	payload: AccountExperimentsLoaderData
	currentHref: string
}) {
	const [feedback, setFeedback] = useState<UiFeedback | null>(() =>
		createUiFeedback(null, 'info'),
	)
	const message = feedback?.message ?? null
	const messageTone = feedback?.tone ?? 'info'

	const capture = useSubmitterScope()
	const invalidate = usePageInvalidation('permissions', { refreshShell: true })
	const mutation = useMutation({
		gcTime: 0,
		mutationFn: (data: { experimentsOptIn: boolean }) =>
			updateExperiments({ data }),
		onMutate: () => invalidate,
		onSettled: (_result, _error, _input, reconcile) => reconcile?.(),
	})
	const saving = mutation.isPending
	const optedIn = mutation.isPending
		? mutation.variables?.experimentsOptIn === true
		: payload.experimentsOptIn
	async function saveOptIn(enabled: boolean) {
		if (saving) return
		const isCurrent = capture()
		setFeedback(createUiFeedback(null))
		try {
			await mutation.mutateAsync({ experimentsOptIn: enabled })
			if (!isCurrent()) return
			setFeedback(
				createUiFeedback(
					enabled
						? 'You are opted into experiments. You can turn this off anytime.'
						: 'You are opted out of experiments.',
					'info',
				),
			)
		} catch (error) {
			if (!isCurrent()) return
			setFeedback(
				createUiFeedback(
					error instanceof Error
						? error.message
						: 'Unable to update experiments preference.',
					'error',
				),
			)
		}
	}

	return (
		<AccountManagementShell
			layout="form"
			currentHref={currentHref}
			busy={saving}
		>
			<AccountPageHeader
				entity="experiments"
				title="Experiments"
				description="Try early, unfinished features. They may change or go away; turn any of them off anytime."
				currentHref={currentHref}
			/>

			{message ? (
				<AccountManagementMessage tone={messageTone}>
					{message}
				</AccountManagementMessage>
			) : null}
			{payload ? (
				<AccountManagementPanel
					title="Experiments you can try"
					description="Turn each one on or off for your account. Your switch wins over any rollout. Read the guide first: it says what you get and what may change."
				>
					<ExperimentCatalog
						experiments={payload.experiments}
						onMessage={(text, tone) => {
							setFeedback(createUiFeedback(text, tone))
						}}
					/>
				</AccountManagementPanel>
			) : null}
			{payload ? (
				<AccountManagementPanel
					title="Early access audience"
					description="Join to be included when Kody rolls an experiment out to people who opted in. A rollout can turn on experiments above that you have not switched yourself."
				>
					<label
						{...css(fieldCss, {
							'--display': 'grid',
							'--grid-template-columns': 'auto 1fr',
							'--gap': spacing.md,
							'--align-items': 'start',
						})}
					>
						<Checkbox
							checked={optedIn}
							disabled={saving}
							onChange={(event) => {
								if (!(event.currentTarget instanceof HTMLInputElement)) {
									return
								}
								void saveOptIn(event.currentTarget.checked)
							}}
							{...css({
								'--width': '1.25rem',
								'--height': '1.25rem',
								'--margin-top': spacing.xs,
								'--accent-color': colors.primary,
							})}
						/>
						<span {...css(stackCss('xs'))}>
							<span
								{...css(fieldLabelCss, {
									'--font-size': typography.fontSize.base,
								})}
							>
								Opt into experiments
							</span>
							<span {...css(fieldDescriptionCss)}>
								Expect unfinished UI, changing behavior, and occasional rough
								edges. Opt out here whenever you want to leave the audience.
							</span>
						</span>
					</label>
					{optedIn ? (
						<p
							{...css({
								'--margin': 0,
								'--color': colors.textMuted,
								'--font-size': typography.fontSize.sm,
								'--max-width': '60ch',
							})}
						>
							You are in the experiments audience. Individual flags still need
							to be enabled (globally, by percentage, or by override) before you
							see them.
						</p>
					) : (
						<p
							{...css({
								'--margin': 0,
								'--color': colors.textMuted,
								'--font-size': typography.fontSize.sm,
								'--max-width': '60ch',
							})}
						>
							No experiments are targeted at you while this is off. When
							something is ready for a wider dogfood, it can use this audience.
							You will only see it after you opt in and the flag is on for you.
						</p>
					)}
					{saving ? (
						<p
							{...css({
								'--margin': 0,
								'--color': colors.textMuted,
								'--font-size': typography.fontSize.sm,
							})}
						>
							Saving…
						</p>
					) : null}
				</AccountManagementPanel>
			) : null}
		</AccountManagementShell>
	)
}

function ExperimentCatalog({
	experiments,
	onMessage,
}: {
	experiments: Array<SelfServeExperimentState>
	onMessage: (text: string, tone: 'info' | 'error') => void
}) {
	const capture = useSubmitterScope()
	const invalidate = usePageInvalidation('permissions', { refreshShell: true })
	const mutation = useMutation({
		gcTime: 0,
		mutationFn: (data: {
			experiment: SelfServeExperimentState['id']
			enabled: boolean
		}) => setExperiment({ data }),
		onMutate: () => invalidate,
		onSettled: (_result, _error, _input, reconcile) => reconcile?.(),
	})
	async function toggle(
		experiment: SelfServeExperimentState,
		enabled: boolean,
	) {
		if (mutation.isPending) return
		const isCurrent = capture()
		try {
			await mutation.mutateAsync({ experiment: experiment.id, enabled })
			if (!isCurrent()) return
			onMessage(
				enabled
					? `${experiment.title} is on for your account.`
					: `${experiment.title} is off for your account.`,
				'info',
			)
		} catch (error) {
			if (!isCurrent()) return
			onMessage(
				error instanceof Error
					? error.message
					: `Unable to update ${experiment.title}.`,
				'error',
			)
		}
	}
	return (
		<ul {...css(catalogListCss)} data-testid="experiment-catalog">
			{experiments.map((experiment) => {
				const pending =
					mutation.isPending && mutation.variables?.experiment === experiment.id
				const enabled = pending
					? mutation.variables?.enabled === true
					: experiment.enabled
				const inputId = `experiment-${experiment.id}`
				return (
					<li
						key={experiment.id}
						className={catalogItemClass}
						data-experiment={experiment.id}
						data-enabled={enabled ? 'true' : 'false'}
					>
						<Checkbox
							id={inputId}
							checked={enabled}
							disabled={mutation.isPending}
							aria-describedby={`${inputId}-summary`}
							onChange={(event) =>
								void toggle(experiment, event.currentTarget.checked)
							}
							{...css(checkboxCss)}
						/>
						<div
							{...css({
								'--display': 'grid',
								'--gap': spacing.xs,
								'--min-width': '0',
							})}
						>
							<div className={catalogHeadingClass}>
								<label htmlFor={inputId} {...catalogTitleProps}>
									{experiment.title}
								</label>
								<span
									{...css(enabled ? statusOnCss : statusOffCss)}
									data-testid={`${experiment.id}-status`}
								>
									{pending ? 'Saving…' : enabled ? 'On' : 'Off'}
								</span>
							</div>
							<p id={`${inputId}-summary`} className={catalogSummaryClass}>
								{experiment.summary}
							</p>
							<p className={catalogMetaClass}>
								{experiment.stage}{' '}
								{experiment.choice === 'kody' && enabled
									? 'Kody turned this on for you. '
									: null}
								<TextLink href={experiment.docsPath}>Read the guide</TextLink>
							</p>
						</div>
					</li>
				)
			})}
		</ul>
	)
}

const catalogListCss = {
	'--list-style': 'none',
	'--margin': 0,
	'--padding': 0,
	'--display': 'grid',
	'--gap': spacing.lg,
}

const [catalogItemClass] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': 'auto 1fr',
	'--gap': 'var(--space_md)',
	'--align-items': 'start',
	'--padding-top': 'var(--space_lg)',
	'--border-top': '1px solid var(--color_border)',
	'--{&:first-of-type}_padding-top': 0,
	'--{&:first-of-type}_border-top': 'none',
})()

const checkboxCss = { '--margin-top': spacing.xs }

const [catalogHeadingClass] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
})()

const catalogTitleProps = css(fieldLabelCss, {
	'--font-size': typography.fontSize.base,
	'--cursor': 'pointer',
})

const statusBaseCss = {
	'--padding': `0.05rem ${spacing.sm}`,
	'--border-radius': '999px',
	'--font-size': typography.fontSize.xs,
	'--font-weight': 600,
	'--border': `1px solid ${colors.border}`,
}

const statusOnCss = css(statusBaseCss, {
	'--color': colors.primary,
	'--border-color': colors.primary,
}).style

const statusOffCss = css(statusBaseCss, { '--color': colors.textMuted }).style

const [catalogSummaryClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_text)',
	'--max-width': '62ch',
})()

const [catalogMetaClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_text-muted)',
	'--font-size': 'var(--size_sm)',
	'--max-width': '62ch',
})()
