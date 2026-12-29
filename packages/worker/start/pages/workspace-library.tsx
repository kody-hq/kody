/** @jsxImportSource @emotion/react */
import { useState } from 'react'
import {
	workspaceLibraryPath,
	workspaceStartPath,
	orgResourcePath,
} from '#universal/org-pages.ts'
import { buildCommunityIndexHref } from '#universal/community-search.ts'
import { routes } from '#universal/routes.ts'
import { colors, spacing, radius } from '#universal/styles/tokens.ts'
import { matchesSearchQuery } from '#client/search-filter.ts'
import { useWorkHistory, useWorkVisit } from '../workspace-history.ts'
import type {
	SavedWork,
	WorkspaceLibrary as LibraryData,
} from '../workspace-library-query.ts'
import { Button } from '../components/button.tsx'
import { CopyTextButton } from '../components/copy-text-button.tsx'
import { IdentityIconMark } from '../components/identity-icon-mark.tsx'
import { renderIcon } from '../components/icon.tsx'
import { Input } from '../components/input.tsx'
import { Inline, Stack } from '../components/layout.tsx'
import { TextLink } from '../components/text-link.tsx'
import { SiteLink } from '../components/site-link.tsx'
import {
	AccountManagementShell,
	AccountManagementMessage,
	AccountPageHeader,
	AccountManagementPanel,
} from './account-management-components.tsx'

export function LibraryUnavailable({
	slug,
	retryHref,
}: {
	slug: string
	retryHref: string
}) {
	return (
		<AccountManagementMessage tone="error">
			<Inline as="span">
				Couldn’t load saved work.{' '}
				<TextLink reloadDocument href={retryHref}>
					Try again
				</TextLink>
				<TextLink href={orgResourcePath(slug, 'apps')}>Open apps</TextLink>
				<TextLink href={orgResourcePath(slug, 'activity')}>
					View activity
				</TextLink>
			</Inline>
		</AccountManagementMessage>
	)
}

function PinButton({
	name,
	pinned,
	toggle,
}: {
	name: string
	pinned: boolean
	toggle: () => void
}) {
	const label = pinned ? 'Unpin ' + name : 'Pin ' + name
	return (
		<Button
			type="button"
			variant="ghost"
			iconOnly
			size="sm"
			title={label}
			aria-label={label}
			aria-pressed={pinned}
			onClick={toggle}
		>
			<span
				css={{
					display: 'flex',
					color: pinned ? colors.primaryText : colors.textMuted,
					'& svg path': { fill: pinned ? 'currentColor' : undefined },
				}}
			>
				{renderIcon('star', { size: '1.1rem' })}
			</span>
		</Button>
	)
}

function features(item: SavedWork) {
	return [
		item.appHref ? 'App' : null,
		item.jobCount ? 'Has a schedule' : null,
		item.webhookCount ? 'Runs on events' : null,
	]
		.filter(Boolean)
		.join(' · ')
}

export function WorkList({
	tiles = false,
	slug,
	items,
}: {
	slug: string
	items: Array<SavedWork>
	tiles?: boolean
}) {
	const { isPinned, toggle, visit } = useWorkHistory(slug)
	return (
		<Stack
			as="ul"
			gap="xs"
			css={
				tiles
					? {
							display: 'grid',
							gridTemplateColumns:
								'repeat(auto-fit,minmax(min(100%,16rem),1fr))',
							gap: spacing.sm,
							'& > li': {
								border: '1px solid ' + colors.border,
								borderRadius: radius.lg,
								padding: spacing.xs,
								minWidth: 0,
								flexWrap: 'wrap',
							},
						}
					: { '& > li + li': { borderTop: '1px solid ' + colors.borderSubtle } }
			}
		>
			{items.map((item) => (
				<li
					key={item.kodyId}
					css={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}
				>
					<SiteLink
						href={workspaceLibraryPath(slug, item.kodyId)}
						resetScroll
						css={{
							flex: tiles ? '1 1 8rem' : 1,
							minWidth: 0,
							display: 'flex',
							gap: spacing.md,
							alignItems: 'center',
							padding: spacing.sm,
							textDecoration: 'none',
							borderRadius: radius.lg,
							color: colors.text,
							'&:hover': { backgroundColor: colors.primarySoftest },
						}}
					>
						<IdentityIconMark
							name={item.name}
							iconUrl={item.iconUrl}
							size="card"
						/>
						<span css={{ display: 'grid', gap: 2, minWidth: 0 }}>
							<strong css={{ overflowWrap: 'anywhere', fontWeight: 600 }}>
								{item.name}
							</strong>
							{(tiles ? null : item.description) || features(item) ? (
								<span
									css={{
										color: colors.textMuted,
										fontSize: '0.85rem',
										overflow: 'hidden',
										textOverflow: 'ellipsis',
										whiteSpace: 'nowrap',
									}}
								>
									{(tiles ? null : item.description) || features(item)}
								</span>
							) : null}
						</span>
					</SiteLink>
					{item.appHref ? (
						<Button
							size="sm"
							variant="secondary"
							href={item.appHref}
							onClick={async (event) => {
								if (event.defaultPrevented) return
								const from = window.location.href
								const destination = event.currentTarget.href
								const recorded = visit(item.kodyId)
								if (
									event.button !== 0 ||
									event.metaKey ||
									event.ctrlKey ||
									event.shiftKey ||
									event.altKey
								)
									return
								// A full navigation cancels a queued Web Lock request.
								event.preventDefault()
								try {
									await recorded
								} finally {
									// On Home, recording a visit can move the link to Recently used.
									if (window.location.href === from)
										window.location.assign(destination)
								}
							}}
							reloadDocument
						>
							Open app
						</Button>
					) : null}
					<PinButton
						name={item.name}
						pinned={isPinned(item.kodyId)}
						toggle={() => toggle(item.kodyId)}
					/>
				</li>
			))}
		</Stack>
	)
}

function WorkDetail({ slug, item }: { slug: string; item: SavedWork }) {
	const { isPinned, toggle } = useWorkHistory(slug)
	const params = { username: slug, kodyId: item.kodyId }
	const prompt = `Use the existing @${slug}/${item.kodyId} in Kody. Tell me what it can do and ask what I’d like to do with it before running anything.`
	const kind = features(item)
	return (
		<Stack gap="xl">
			<Inline justify="between">
				<Button
					href={workspaceLibraryPath(slug)}
					resetScroll
					variant="ghost"
					size="sm"
				>
					{renderIcon('chevron-left')}Library
				</Button>
				<Inline>
					<PinButton
						name={item.name}
						pinned={isPinned(item.kodyId)}
						toggle={() => toggle(item.kodyId)}
					/>
					{item.canShare ? (
						<Button
							variant="secondary"
							size="sm"
							href={routes.communityPackageCollaborators.href(params)}
						>
							{renderIcon('users')}Share
						</Button>
					) : null}
				</Inline>
			</Inline>
			<Inline wrap={false} gap="md">
				<IdentityIconMark
					name={item.name}
					iconUrl={item.iconUrl}
					size="detail"
				/>
				<Stack gap="xs">
					<h1
						css={{
							margin: 0,
							letterSpacing: '-0.03em',
							lineHeight: 1.2,
							overflowWrap: 'anywhere',
						}}
					>
						{item.name}
					</h1>
					{kind ? <span css={{ color: colors.textMuted }}>{kind}</span> : null}
				</Stack>
			</Inline>
			{item.description ? (
				<p css={{ margin: 0, maxWidth: '65ch', overflowWrap: 'anywhere' }}>
					{item.description}
				</p>
			) : null}
			{item.appHref ? (
				<Inline>
					<Button href={item.appHref} reloadDocument>
						Open app {renderIcon('arrow-up-right')}
					</Button>
				</Inline>
			) : null}
			{item.readable ? (
				<AccountManagementPanel title="Use with an agent">
					<p css={{ margin: 0, color: colors.textMuted }}>
						Paste this into a connected agent to pick up where you left off.
					</p>
					<p css={{ margin: 0, overflowWrap: 'anywhere' }}>{prompt}</p>
					<Inline>
						<CopyTextButton
							value={prompt}
							idleLabel="Copy prompt"
							variant={item.appHref ? 'secondary' : 'primary'}
						/>
					</Inline>
				</AccountManagementPanel>
			) : null}
			<Inline>
				{item.readable && item.jobCount > 0 ? (
					<Button
						variant="secondary"
						href={
							orgResourcePath(slug, 'jobs') +
							'?' +
							new URLSearchParams({ view: 'all', work: item.kodyId })
						}
					>
						{renderIcon('clock')}Schedules
					</Button>
				) : null}
				{item.readable ? (
					<Button
						variant="secondary"
						href={routes.communityPackageCredentials.href(params)}
					>
						{renderIcon('plug')}Connections
					</Button>
				) : null}
				{item.readable ? (
					<Button
						variant="secondary"
						href={routes.communityPackageTriggers.href(params)}
					>
						{renderIcon('refresh')}Triggers
					</Button>
				) : null}
				{item.canOpenDetail ? (
					<Button
						variant="ghost"
						href={routes.communityPackage.href(params) + '?stay'}
					>
						{renderIcon('code')}Repository
					</Button>
				) : null}
			</Inline>
		</Stack>
	)
}

export function WorkspaceLibrary({
	data,
	slug,
	selected,
}: {
	data: LibraryData
	slug: string
	selected?: string
}) {
	const { isPinned } = useWorkHistory(slug)
	const [search, setSearch] = useState('')
	const [filter, setFilter] = useState('All')
	const item = data.items.find((entry) => entry.kodyId === selected)
	useWorkVisit(slug, item?.kodyId)
	const href = workspaceLibraryPath(slug)
	const filtered = data.items.filter(
		(work) =>
			(filter === 'All' ||
				(filter === 'Pinned' && isPinned(work.kodyId)) ||
				(filter === 'Scheduled' && work.jobCount > 0)) &&
			matchesSearchQuery(search, [
				work.name,
				work.kodyId,
				work.description,
				...work.tags,
			]),
	)
	return (
		<AccountManagementShell layout="detail" currentHref={href}>
			{data.inventoryUnavailable ? (
				<LibraryUnavailable
					slug={slug}
					retryHref={workspaceLibraryPath(slug, selected)}
				/>
			) : selected ? (
				item ? (
					<WorkDetail slug={slug} item={item} />
				) : (
					<Stack align="start">
						<h1>This item is no longer available</h1>
						<Button href={href}>Back to Library</Button>
					</Stack>
				)
			) : (
				<>
					<AccountPageHeader
						title="Library"
						currentHref={href}
						actions={
							<TextLink href={buildCommunityIndexHref({ installOrg: slug })}>
								Browse community
							</TextLink>
						}
					/>
					{data.items.length ? (
						<Stack>
							<Inline justify="between">
								<Input
									type="search"
									aria-label="Search your library"
									placeholder="Search by name or what it does"
									value={search}
									onChange={(event) => setSearch(event.target.value)}
									css={{ flex: '1 1 15rem', minWidth: 0 }}
								/>
								<Inline gap="xs">
									{['All', 'Pinned', 'Scheduled'].map((label) => (
										<Button
											key={label}
											variant={filter === label ? 'secondary' : 'ghost'}
											size="sm"
											aria-pressed={filter === label}
											onClick={() => setFilter(label)}
										>
											{label}
										</Button>
									))}
								</Inline>
							</Inline>
							{filtered.length ? (
								<WorkList slug={slug} items={filtered} />
							) : (
								<p role="status">
									{filter === 'Pinned' && !search
										? 'Use the star beside an item to pin it to your sidebar.'
										: 'No matching items.'}
								</p>
							)}
						</Stack>
					) : (
						<Stack align="start">
							<p css={{ margin: 0 }}>
								Work you save with an agent will appear here.
							</p>
							<Button href={workspaceStartPath(slug)}>
								Choose a first project
							</Button>
						</Stack>
					)}
				</>
			)}
		</AccountManagementShell>
	)
}
