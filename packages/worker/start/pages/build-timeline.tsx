/** @jsxImportSource @emotion/react */
import { buildsHref, type BuildView } from '#universal/builds.ts'
import {
	colors,
	mq,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { SiteLink } from '../components/site-link.tsx'
import {
	compareStages,
	duration,
	elapsed,
	phaseName,
	pipeline,
	stateLabels,
	type BuildDetail,
} from './build-pipeline.ts'
import {
	hairline,
	mono,
	muted,
	panel,
	row,
	stateColor,
	StatusMark,
} from './build-ui.tsx'

export type BuildComparison = BuildDetail | 'unavailable' | 'loading'
export function Timeline({
	stages,
	comparison,
	total,
	orgSlug,
	id,
	view,
}: {
	stages: ReturnType<typeof pipeline>
	comparison?: BuildComparison
	total: number | null
	orgSlug: string
	id: string
	view: BuildView
}) {
	const prior =
		typeof comparison === 'object' ? pipeline(comparison, comparison.asOf) : []
	const priorTotal =
		typeof comparison === 'object'
			? elapsed(comparison.run, comparison.asOf)
			: null
	const scale =
		prior.length && priorTotal && total ? Math.max(total, priorTotal) : total
	const factor = scale && total ? total / scale : 1
	const priorFactor = scale && priorTotal ? priorTotal / scale : 1
	const { pairs, omitted } = compareStages(stages, prior)
	const comparing = prior.length > 0
	const grid = {
		display: 'grid',
		gridTemplateColumns:
			'minmax(10em, 22%) minmax(0,1fr) ' + (comparing ? '6em 5em' : '5em'),
		gap: spacing.md,
		alignItems: 'center',
		paddingInline: spacing.sm,
		[mq.mobile]: {
			gridTemplateColumns: comparing
				? 'minmax(0, 37%) minmax(0,1fr) 4em 4.5em'
				: 'minmax(0, 40%) minmax(0,1fr) 4.5em',
			gap: spacing.sm,
		},
	}
	return (
		<nav
			aria-label="Pipeline stages"
			css={{
				...panel,
				paddingBlock: spacing.sm,
				fontSize: typography.fontSize.sm,
			}}
		>
			{comparison ? (
				<div
					role="status"
					css={{
						...row,
						...muted,
						marginInline: spacing.sm,
						paddingBottom: spacing.sm,
					}}
				>
					{comparison === 'loading' ? (
						'Loading comparison…'
					) : !comparing ? (
						'No stage timings available for the previous success.'
					) : (
						<>
							<span
								css={{
									width: 18,
									height: 4,
									background: colors.textMuted,
									borderRadius: radius.full,
								}}
							/>
							<span>
								Previous success
								{priorTotal != null ? ' · ' + duration(priorTotal) : ''}
							</span>
							{omitted.length ? (
								<span>
									Only in previous build ·{' '}
									{omitted.map((stage) => phaseName(stage.phase)).join(', ')}
								</span>
							) : null}
						</>
					)}
				</div>
			) : null}
			<div css={{ ...grid, ...muted, paddingBottom: spacing.xs }}>
				<strong css={{ color: colors.text }}>Pipeline</strong>
				{scale != null ? (
					<span
						aria-hidden
						css={{
							...mono,
							display: 'flex',
							justifyContent: 'space-between',
							fontSize: typography.fontSize.xs,
						}}
					>
						<span>0</span>
						<span css={{ [mq.mobile]: { display: 'none' } }}>
							{duration(scale / 2)}
						</span>
						<span>{duration(scale)}</span>
					</span>
				) : (
					<span />
				)}
				<span css={{ textAlign: 'right' }}>Time</span>
				{comparing ? <span css={{ textAlign: 'right' }}>Change</span> : null}
			</div>
			{stages.map((stage) => {
				const selected = stage.key === view.stage
				const label = phaseName(stage.phase)
				const batches = stage.live ? stage.batches : undefined
				const color = stateColor[stage.state]
				const previous = pairs.get(stage.key)
				const delta = previous ? stage.ms - previous.ms : null
				const change =
					delta === null
						? 'New'
						: delta === 0
							? 'Same'
							: (delta > 0 ? '+' : '−') + duration(Math.abs(delta))
				return (
					<SiteLink
						key={stage.key}
						preload={false}
						href={buildsHref(
							orgSlug,
							{
								...view,
								stage: selected ? undefined : stage.key,
								line: undefined,
								endLine: undefined,
							},
							id,
						)}
						resetScroll={false}
						aria-current={selected ? 'step' : undefined}
						aria-label={
							label +
							', ' +
							stateLabels[stage.state] +
							(batches
								? ', ' +
									batches.done +
									' of ' +
									batches.total +
									' batches finished'
								: '') +
							', ' +
							duration(stage.ms) +
							(comparing ? ', ' + change : '') +
							', ' +
							(selected ? 'show all stages' : 'filter log')
						}
						css={{
							...grid,
							textDecoration: 'none',
							color: colors.text,
							background: selected ? colors.primarySoft : undefined,
							'&:hover': {
								background: selected
									? colors.primarySoftStrong
									: colors.primarySoftest,
							},
							minHeight: 32,
						}}
					>
						<span
							css={{
								...row,
								flexWrap: 'nowrap',
								gap: spacing.sm,
								position: 'relative',
								fontWeight: selected ? 600 : 400,
								paddingBlock: spacing.xs,
							}}
						>
							<StatusMark state={stage.state} />
							<span>
								{label}
								{batches ? (
									<span css={muted}>
										{' '}
										{batches.done}/{batches.total}
									</span>
								) : null}
							</span>
						</span>
						<span
							aria-hidden
							css={{
								position: 'relative',
								display: 'flex',
								alignItems: 'center',
								alignSelf: 'stretch',
								minHeight: 32,
								backgroundImage:
									'linear-gradient(to right, ' +
									colors.borderSubtle +
									' 1px, transparent 1px)',
								backgroundSize: '25% 100%',
								borderRight: hairline,
							}}
						>
							<span
								css={{
									position: 'absolute',
									height: 10,
									borderRadius: radius.sm,
									background: color,
									left: 'min(calc(100% - 3px), ' + stage.offset * factor + '%)',
									transform: comparing ? 'translateY(-3px)' : undefined,
									width: 'max(3px,' + stage.width * factor + '%)',
									...(stage.live
										? {
												backgroundImage:
													'repeating-linear-gradient(120deg,transparent 0 5px,rgba(255,255,255,0.28) 5px 9px)',
											}
										: {}),
									...(selected
										? { outline: '2px solid ' + color, outlineOffset: 2 }
										: {}),
								}}
							/>
							{previous ? (
								<span
									title={'Previous success · ' + duration(previous.ms)}
									css={{
										position: 'absolute',
										height: 4,
										borderRadius: radius.full,
										background: colors.textMuted,
										transform: 'translateY(7px)',
										left:
											'min(calc(100% - 3px), ' +
											previous.offset * priorFactor +
											'%)',
										width: 'max(3px,' + previous.width * priorFactor + '%)',
									}}
								/>
							) : null}
						</span>
						<span
							css={{
								...mono,
								textAlign: 'right',
								color:
									stage.live || stage.state === 'failed' ? color : colors.text,
							}}
						>
							{duration(stage.ms)}
						</span>
						{comparing ? (
							<span
								css={{ ...mono, textAlign: 'right', color: colors.textMuted }}
								title={
									previous
										? 'Previous success · ' + duration(previous.ms)
										: undefined
								}
							>
								{change}
							</span>
						) : null}
					</SiteLink>
				)
			})}
		</nav>
	)
}
