/** @jsxImportSource @emotion/react */
import { useInfiniteQuery, useMutation } from '@tanstack/react-query'
import { matchesSearchQuery } from '#client/search-filter.ts'
import {
	checkDeviceExtension,
	loadDeviceExtensions,
} from '#start/server/device-extensions'
import { routes } from '#universal/routes.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import {
	cardTitleCss,
	descriptionCss,
	sectionTitleCss,
} from '#universal/styles/style-primitives.ts'
import { Button } from '../components/button.tsx'
import { CopyTextButton } from '../components/copy-text-button.tsx'

type Catalog = Awaited<ReturnType<typeof loadDeviceExtensions>>
type Extension = Catalog['extensions'][number]
type Machine = Catalog['machines'][number]

const row = {
	display: 'flex',
	alignItems: 'center',
	justifyContent: 'space-between',
	flexWrap: 'wrap',
	gap: spacing.sm,
} as const

function DeviceRow({
	extension,
	machine,
	orgSlug,
}: {
	extension: Extension
	machine: Machine
	orgSlug: string
}) {
	const check = useMutation({
		mutationFn: () =>
			checkDeviceExtension({
				data: { extension: extension.id, context: machine.id, orgSlug },
			}),
		retry: false,
	})
	const issue = machine.paused
		? 'Paused'
		: machine.status !== 'online'
			? 'Offline'
			: !machine.commands
				? 'Turn on host commands on this machine.'
				: !machine.acceptingRuns
					? 'Not accepting runs'
					: null
	return (
		<li
			css={{
				display: 'grid',
				gap: spacing.sm,
				paddingBlock: spacing.md,
				borderBottom: '1px solid ' + colors.border,
			}}
		>
			<div css={row}>
				<strong css={{ overflowWrap: 'anywhere' }}>{machine.name}</strong>
				{issue ? (
					<span css={descriptionCss}>{issue}</span>
				) : (
					<div css={{ ...row, justifyContent: 'flex-start' }}>
						<Button
							variant="secondary"
							size="sm"
							type="button"
							aria-label={
								'Check ' + extension.name + ' access on ' + machine.name
							}
							pending={check.isPending}
							pendingLabel="Checking..."
							disabled={check.isPending}
							onClick={() => check.mutate()}
						>
							Check access
						</Button>
						<CopyTextButton
							variant="secondary"
							size="sm"
							idleLabel="Copy agent prompt"
							ariaLabel={
								'Copy ' + extension.name + ' agent prompt for ' + machine.name
							}
							value={
								'Use the built-in Kody ' +
								extension.name +
								' extension in my personal account. Run deviceExtensionList in Kody cloud, then deviceExtensionCall with ' +
								JSON.stringify({
									extension: extension.id,
									context: machine.id,
									action: 'status',
								}) +
								'. Report only the access status. Take no other action.'
							}
						/>
					</div>
				)}
			</div>
			{!issue ? (
				<div
					role="status"
					css={{
						'&:empty': { display: 'none' },
						display: 'grid',
						gap: spacing.xs,
					}}
				>
					{check.isError ? (
						<p css={descriptionCss}>
							Couldn’t check access. Check that Kody is running on this machine
							and try again.
						</p>
					) : null}
					{check.data ? (
						<>
							<dl
								css={{
									...row,
									justifyContent: 'flex-start',
									columnGap: spacing.lg,
									margin: 0,
									fontSize: typography.fontSize.sm,
								}}
							>
								{check.data.checks.map(({ label, value }) => (
									<div key={label} css={{ display: 'flex', gap: spacing.xs }}>
										<dt css={{ color: colors.textMuted }}>{label}</dt>
										<dd css={{ margin: 0 }}>{value}</dd>
									</div>
								))}
							</dl>
							{check.data.nextSteps.map((step) => (
								<p key={step} css={descriptionCss}>
									{step}
								</p>
							))}
						</>
					) : null}
				</div>
			) : null}
		</li>
	)
}

export function DeviceExtensions({
	actorKey,
	orgSlug,
	search,
}: {
	actorKey: string | null
	orgSlug: string
	search: string
}) {
	const catalog = useInfiniteQuery({
		queryKey: ['page', actorKey, 'loadDeviceExtensions', { orgSlug }],
		initialPageParam: undefined as string | undefined,
		queryFn: ({ pageParam, signal }) =>
			loadDeviceExtensions({ data: { orgSlug, cursor: pageParam }, signal }),
		getNextPageParam: (page) => page.nextCursor,
		retry: false,
	})
	if (catalog.isPending) return null
	if (!catalog.data)
		return (
			<div css={row} role="status">
				Device extensions are unavailable.
				<Button
					variant="secondary"
					size="sm"
					onClick={() => void catalog.refetch()}
				>
					Try again
				</Button>
			</div>
		)
	const devices = catalog.data.pages.flatMap((page) => page.machines)
	const extensions = (catalog.data.pages[0]?.extensions ?? []).filter(
		(extension) =>
			matchesSearchQuery(search, [
				extension.name,
				extension.description,
				...extension.keywords,
				...devices
					.filter((d) => d.platform === extension.platform)
					.map((d) => d.name),
			]),
	)
	if (!extensions.length && !catalog.hasNextPage) return null
	return (
		<section
			aria-labelledby="device-extensions-heading"
			css={{ display: 'grid', gap: spacing.md, minWidth: 0 }}
		>
			<div css={row}>
				<h2 css={sectionTitleCss} id="device-extensions-heading">
					Device extensions
				</h2>
				<Button
					variant="ghost"
					size="sm"
					href={routes.orgExecutionContexts.href({ orgSlug })}
				>
					Manage machines
				</Button>
			</div>
			{extensions.map((extension) => {
				const compatible = devices.filter(
					(device) => device.platform === extension.platform,
				)
				return (
					<div key={extension.id} css={{ display: 'grid', gap: spacing.xs }}>
						<h3 css={cardTitleCss}>{extension.name}</h3>
						<p css={descriptionCss}>{extension.description}</p>
						{compatible.length ? (
							<ul css={{ margin: 0, padding: 0, listStyle: 'none' }}>
								{compatible.map((machine) => (
									<DeviceRow
										key={machine.id}
										extension={extension}
										machine={machine}
										orgSlug={orgSlug}
									/>
								))}
							</ul>
						) : catalog.hasNextPage ? null : (
							<p css={descriptionCss}>
								Connect a compatible machine you operate and enable host
								commands to get started.
							</p>
						)}
					</div>
				)
			})}
			{catalog.hasNextPage ? (
				<Button
					variant="secondary"
					size="sm"
					disabled={catalog.isFetchingNextPage}
					onClick={() => void catalog.fetchNextPage()}
				>
					{catalog.isFetchNextPageError
						? 'Try loading more machines again'
						: 'More machines'}
				</Button>
			) : null}
		</section>
	)
}
