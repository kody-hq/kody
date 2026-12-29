/** @jsxImportSource @emotion/react */
import { stackCss } from '../components/layout.tsx'
import { Button } from '../components/button.tsx'
import { WorkspaceEmptyFolder } from './workspace-empty-folder.tsx'
import type { ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { readWebsiteSessionInfo } from '#start/server/session-info'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { workspaceDirectoryMediaType } from '#universal/workspace-page.ts'
import { kodyLogoOutlinedSvgMarkup } from '../brand/kody-logo.ts'
import { SiteLink } from '../components/site-link.tsx'
import { FileGlyph } from '../components/file-glyph.tsx'
import {
	PublicShareActions,
	ShareIcon,
	shareActionCss,
} from './public-share-actions.tsx'

type SharedItem = {
	id: string
	name: string
	mediaType: string
	parentId?: string
}
export function PublicFileShell({
	scope,
	file,
	files,
	children,
	openUse = false,
	paged = false,
	nextCursor,
}: {
	scope: { orgSlug: string; rootId: string; token: string }
	file: SharedItem
	files: Array<SharedItem>
	children: ReactNode
	openUse?: boolean
	paged?: boolean
	nextCursor?: string | null
}) {
	const href = (id: string) =>
		`/shared-files/${scope.orgSlug}/${scope.rootId}/${scope.token}?item=${id}`
	const asset = `/shared-file-assets/${scope.orgSlug}/${scope.rootId}/${scope.token}/${file.id}`
	const byId = new Map(files.map((item) => [item.id, item])),
		chain: Array<SharedItem> = [],
		seen = new Set<string>()
	// The opened file arrives without its parent; the share listing has it.
	let current: SharedItem | undefined = byId.get(file.id) ?? file
	while (current && !seen.has(current.id)) {
		chain.unshift(current)
		seen.add(current.id)
		current = current.parentId ? byId.get(current.parentId) : undefined
	}
	const items = files
		.filter((item) => item.parentId === file.id)
		.sort(
			(a, b) =>
				Number(b.mediaType === workspaceDirectoryMediaType) -
					Number(a.mediaType === workspaceDirectoryMediaType) ||
				a.name.localeCompare(b.name, undefined, {
					numeric: true,
					sensitivity: 'base',
				}),
		)
	const paging = (paged || nextCursor) && (
		<nav
			aria-label="Folder pages"
			css={{ display: 'flex', gap: spacing.sm, justifyContent: 'center' }}
		>
			{paged && (
				<Button href={href(file.id)} variant="secondary" size="sm">
					First page
				</Button>
			)}
			{nextCursor && (
				<Button
					href={href(file.id) + '&cursor=' + encodeURIComponent(nextCursor)}
					variant="secondary"
					size="sm"
				>
					Next page
				</Button>
			)}
		</nav>
	)
	const directory = file.mediaType === workspaceDirectoryMediaType
	return (
		<div
			css={{
				height: 'calc(100dvh - var(--desktop-toolbar-height, 0px))',
				display: 'flex',
				flexDirection: 'column',
				background: colors.background,
				color: colors.text,
			}}
		>
			<header
				css={{
					display: 'flex',
					alignItems: 'center',
					gap: spacing.md,
					padding: `${spacing.sm} ${spacing.lg}`,
					borderBottom: `1px solid ${colors.border}`,
					flexShrink: 0,
					minWidth: 0,
					'@media(max-width:600px)': {
						padding: `${spacing.sm} ${spacing.md}`,
						gap: spacing.sm,
						flexWrap: 'wrap',
					},
				}}
			>
				<SiteLink
					href="/"
					aria-label="Kody"
					css={{ display: 'flex', color: colors.text, flexShrink: 0 }}
				>
					<span
						aria-hidden="true"
						css={{ display: 'block', width: 83, height: 24 }}
						dangerouslySetInnerHTML={{
							__html: kodyLogoOutlinedSvgMarkup('currentColor'),
						}}
					/>
				</SiteLink>
				<nav
					aria-label="Shared file path"
					css={{
						display: 'flex',
						alignItems: 'center',
						gap: spacing.sm,
						minWidth: 0,
						flex: 1,
						overflowX: 'auto',
						fontSize: 13,
						'& a': {
							color: colors.text,
							textUnderlineOffset: 3,
							textDecorationColor: colors.border,
						},
						'& a:hover': { textDecorationColor: 'currentColor' },
						'@media(max-width:600px)': { order: 3, flexBasis: '100%' },
					}}
				>
					{chain.map((item, index) => (
						<span
							key={item.id}
							css={{
								display: 'inline-flex',
								gap: spacing.sm,
								alignItems: 'center',
								minWidth: 0,
								maxWidth:
									index === chain.length - 1 ? '100%' : 'min(180px, 45vw)',
								flexShrink: index === chain.length - 1 ? 1 : 0,
							}}
						>
							{index > 0 && (
								<span css={{ color: colors.textMuted, display: 'flex' }}>
									<ShareIcon kind="chevron" />
								</span>
							)}
							{index === chain.length - 1 ? (
								<span
									aria-current="page"
									css={{
										whiteSpace: 'nowrap',
										overflow: 'hidden',
										textOverflow: 'ellipsis',
									}}
								>
									{item.name}
								</span>
							) : (
								<SiteLink
									href={href(item.id)}
									title={item.name}
									css={{
										minWidth: 0,
										whiteSpace: 'nowrap',
										overflow: 'hidden',
										textOverflow: 'ellipsis',
									}}
								>
									{item.name}
								</SiteLink>
							)}
						</span>
					))}
				</nav>
				<div
					css={{
						display: 'flex',
						gap: spacing.xs,
						alignItems: 'center',
						marginLeft: 'auto',
					}}
				>
					<PublicShareActions
						key={file.id}
						scope={{ ...scope, itemId: file.id }}
						name={file.name}
						downloadUrl={directory ? undefined : asset}
						openOnLoad={openUse}
					/>
				</div>
			</header>
			<section
				aria-label={file.name}
				css={{
					flex: 1,
					minHeight: 0,
					overflow: 'auto',
					display: 'flex',
					flexDirection: 'column',
				}}
			>
				{directory ? (
					<div
						css={{
							...stackCss('lg'),
							width: '100%',
							maxWidth: 1040,
							boxSizing: 'border-box',
							marginInline: 'auto',
							padding: `clamp(${spacing.md}, 4vw, ${spacing.xl}) clamp(${spacing.md}, 4vw, ${spacing.lg})`,
						}}
					>
						<div
							css={{
								display: 'flex',
								gap: spacing.md,
								alignItems: 'center',
							}}
						>
							<ShareIcon kind="folder" />
							<h1
								css={{
									margin: 0,
									minWidth: 0,
									overflowWrap: 'anywhere',
									fontSize: 26,
								}}
							>
								{file.name}
							</h1>
						</div>
						<div css={{ display: 'grid', gap: 0 }}>
							{items.length === 0 ? (
								<WorkspaceEmptyFolder />
							) : (
								items.map((item) => (
									<SiteLink
										key={item.id}
										href={href(item.id)}
										css={{
											display: 'flex',
											gap: spacing.md,
											alignItems: 'center',
											padding: `${spacing.md} ${spacing.sm}`,
											borderBottom: `1px solid ${colors.borderSubtle}`,
											fontSize: 14,
											color: colors.text,
											textDecoration: 'none',
											'&:hover': { background: colors.borderSubtle },
											'&:focus-visible': {
												outline: `2px solid ${colors.primary}`,
											},
										}}
									>
										<span css={{ display: 'flex', color: colors.textMuted }}>
											<FileGlyph name={item.name} mediaType={item.mediaType} />
										</span>
										<span
											css={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}
										>
											{item.name}
										</span>
										<ShareIcon kind="chevron" />
									</SiteLink>
								))
							)}
						</div>
						{paging}
						<p
							css={{
								color: colors.textMuted,
								fontSize: 12,
								margin: 0,
							}}
						>
							Shared by @{scope.orgSlug}
						</p>
					</div>
				) : (
					<>
						{children}
						{items.length > 0 && (
							<nav
								aria-label="Shared contents"
								css={{
									maxWidth: 880,
									width: '100%',
									boxSizing: 'border-box',
									padding: `${spacing.md} ${spacing.xl} ${spacing.xl}`,
									marginInline: 'auto',
									display: 'grid',
									gap: spacing.xs,
								}}
							>
								{items.map((item) => (
									<SiteLink
										key={item.id}
										href={href(item.id)}
										css={{
											...shareActionCss,
											justifyContent: 'flex-start',
											minWidth: 0,
											whiteSpace: 'normal',
											overflowWrap: 'anywhere',
											fontSize: 14,
										}}
									>
										<FileGlyph name={item.name} mediaType={item.mediaType} />
										{item.name}
									</SiteLink>
								))}
							</nav>
						)}
						{paging}
					</>
				)}
			</section>
		</div>
	)
}
export function SharedFileUnavailable() {
	// The same check the Save a copy dialog makes: who is looking at the page.
	const session = useQuery({
		queryKey: ['website-session'],
		queryFn: () => readWebsiteSessionInfo(),
		retry: false,
		staleTime: 0,
	})
	return (
		<div
			css={{
				minHeight: 'calc(100dvh - var(--desktop-toolbar-height, 0px))',
				display: 'grid',
				placeItems: 'center',
				background: colors.background,
				color: colors.text,
				padding: spacing.lg,
				boxSizing: 'border-box',
			}}
		>
			<div
				css={{
					...stackCss('md', 'center'),
					maxWidth: 360,
					textAlign: 'center',
				}}
			>
				<span
					aria-label="Kody"
					css={{ display: 'inline-block', width: 96, height: 28 }}
					dangerouslySetInnerHTML={{
						__html: kodyLogoOutlinedSvgMarkup('currentColor'),
					}}
				/>
				<h1 css={{ fontSize: 22, margin: `${spacing.md} 0 0` }}>
					This link is unavailable
				</h1>
				<p
					css={{
						fontSize: 14,
						lineHeight: 1.6,
						color: colors.textMuted,
						margin: 0,
					}}
				>
					Ask the sender for a new link or a direct invitation.
				</p>
				{/* Reserve the row so the text does not move when the check lands. */}
				<div css={{ minHeight: 44, display: 'grid', placeItems: 'center' }}>
					{/* A failed check does not mean signed out: offer the way in that works either way. */}
					{session.isPending ? null : session.data || session.isError ? (
						<Button href="/" variant="secondary" size="sm">
							Go to Kody <ShareIcon kind="arrow" />
						</Button>
					) : (
						<Button href="/login" variant="secondary" size="sm">
							Sign in to Kody <ShareIcon kind="arrow" />
						</Button>
					)}
				</div>
			</div>
		</div>
	)
}
