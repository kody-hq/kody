/** @jsxImportSource @emotion/react */
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { buildsHref, type BuildFilters } from '#universal/builds.ts'
import { routes } from '#universal/routes.ts'
import { TextLink } from '../components/text-link.tsx'
import { startBuildCheck } from '#start/server/builds'
import { renderIcon, type IconName } from '../components/icon.tsx'
import {
	diagnosticLocation,
	statusLabel,
	type BuildRun,
	type BuildState,
} from './build-pipeline.ts'

export const row = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: spacing.sm,
	alignItems: 'center',
	minWidth: 0,
} as const
export const stack = {
	display: 'grid',
	minWidth: 0,
	gap: spacing.md,
	gridTemplateColumns: 'minmax(0,1fr)',
}
export const muted = {
	color: colors.textMuted,
	fontSize: typography.fontSize.sm,
}
export const mono = {
	fontFamily: typography.fontFamilyMono,
	fontSize: typography.fontSize.sm,
	fontVariantNumeric: 'tabular-nums',
} as const
export const panel = {
	border: '1px solid ' + colors.borderSubtle,
	borderRadius: radius.lg,
	background: colors.surface,
	minWidth: 0,
}
export const hairline = '1px solid ' + colors.borderSubtle
export const ellipsis = {
	whiteSpace: 'nowrap',
	overflow: 'hidden',
	textOverflow: 'ellipsis',
	minWidth: 0,
} as const
export const stateColor: Record<BuildState, string> = {
	passed: colors.primaryText,
	failed: colors.danger,
	active: colors.warningText,
	approval: colors.warningText,
	cancelled: colors.textMuted,
	finished: colors.textMuted,
	skipped: colors.textMuted,
}
const icons: Record<BuildState, IconName> = {
	active: 'play',
	failed: 'close',
	passed: 'check',
	approval: 'pause',
	cancelled: 'close',
	skipped: 'chevron-right',
	finished: 'clock',
}

export function StatusMark({ state }: { state: BuildState }) {
	return (
		<span
			aria-hidden
			css={{
				display: 'inline-grid',
				placeItems: 'center',
				color: stateColor[state],
				flexShrink: 0,
				height: 16,
				width: 16,
				borderRadius: radius.full,
				boxSizing: 'border-box',
				background: 'color-mix(in srgb, currentColor 11%, transparent)',
				border: '1px solid currentColor',
			}}
		>
			{renderIcon(icons[state], { size: '10px' })}
		</span>
	)
}
export function Status({ run }: { run: BuildRun }) {
	return (
		<span
			css={{
				...row,
				gap: spacing.sm,
				fontSize: typography.fontSize.sm,
				fontWeight: typography.fontWeight.semibold,
				color: stateColor[run.state],
				whiteSpace: 'nowrap',
				flexWrap: 'nowrap',
			}}
		>
			<StatusMark state={run.state} />
			{statusLabel(run)}
		</span>
	)
}

export function BuildSourceLink({
	orgSlug,
	run,
	text,
	inline = false,
}: {
	orgSlug: string
	run: BuildRun
	text: string
	inline?: boolean
}) {
	const location = diagnosticLocation(run, text)
	if (!location) return inline ? text : null
	const { repo, commit, path, line, position } = location
	return (
		<>
			<TextLink
				tone={inline ? 'prose' : 'inherit'}
				css={{ ...mono, overflowWrap: 'anywhere' }}
				preload={false}
				href={
					routes.communityPackageTree.href({
						username: orgSlug,
						kodyId: repo,
						ref: commit,
						relativePath: path,
					}) +
					'#L' +
					line
				}
				title={'Open line ' + line + ' at commit ' + commit.slice(0, 10)}
			>
				{renderIcon('file')} {inline ? position : path + ':' + line}
			</TextLink>
			{inline ? text.trimStart().slice(position.length) : null}
		</>
	)
}

export function useCheckBuild(
	actorKey: string | null,
	orgSlug: string,
	filters: BuildFilters,
) {
	const navigate = useNavigate()
	const client = useQueryClient()
	return useMutation({
		mutationFn: (
			target: Parameters<typeof startBuildCheck>[0]['data']['target'],
		) => startBuildCheck({ data: { orgSlug, target } }),
		onSuccess: async ({ id }) => {
			await client.invalidateQueries({
				queryKey: ['page', actorKey, 'listBuilds', { orgSlug }],
				refetchType: 'none',
			})
			await navigate({
				href: buildsHref(
					orgSlug,
					{
						...filters,
						stage: undefined,
						line: undefined,
						endLine: undefined,
						compare: undefined,
						log: undefined,
					},
					id,
				),
			})
		},
	})
}
