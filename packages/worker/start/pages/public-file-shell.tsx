import { css } from '@tokenami/css'
import { stackCss } from '../components/layout.tsx'
import { Button } from '../components/button.tsx'
import { WorkspaceEmptyFolder } from './workspace-empty-folder.tsx'
import type { ReactNode } from 'react'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { workspaceDirectoryMediaType } from '#universal/workspace-page.ts'
import { kodyLogoOutlinedSvgMarkup } from '../brand/kody-logo.ts'
import { SiteLink } from '../components/site-link.tsx'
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
}: {
	scope: { orgSlug: string; rootId: string; token: string }
	file: SharedItem
	files: Array<SharedItem>
	children: ReactNode
	openUse?: boolean
}) {
	const href = (id: string) =>
		`/shared-files/${scope.orgSlug}/${scope.rootId}/${scope.token}?item=${id}`
	const asset = `/shared-file-assets/${scope.orgSlug}/${scope.rootId}/${scope.token}/${file.id}`
	const byId = new Map(files.map((item) => [item.id, item])),
		chain: Array<SharedItem> = [],
		seen = new Set<string>()
	let current: SharedItem | undefined = file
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
	const directory = file.mediaType === workspaceDirectoryMediaType
	return (
		<div
			{...css({
				'--height': 'calc(100dvh - var(--desktop-toolbar-height, 0px))',
				'--display': 'flex',
				'--flex-direction': 'column',
				'--background': colors.background,
				'--color': colors.text,
			})}
		>
			<header
				{...css({
					'--display': 'flex',
					'--align-items': 'center',
					'--gap': spacing.md,
					'--padding': `${spacing.sm} ${spacing.lg}`,
					'--border-bottom': `1px solid ${colors.border}`,
					'--flex-shrink': 0,
					'--min-width': '0',
					'--max-600_padding': `${spacing.sm} ${spacing.md}`,
					'--max-600_gap': spacing.sm,
					'--max-600_flex-wrap': 'wrap',
				})}
			>
				<SiteLink
					href="/"
					aria-label="Kody"
					{...css({
						'--display': 'flex',
						'--color': colors.text,
						'--flex-shrink': 0,
					})}
				>
					<span
						aria-hidden="true"
						{...css({
							'--display': 'block',
							'--width': '83px',
							'--height': '24px',
						})}
						dangerouslySetInnerHTML={{
							__html: kodyLogoOutlinedSvgMarkup('currentColor'),
						}}
					/>
				</SiteLink>
				<nav
					aria-label="Shared file path"
					{...css({
						'--display': 'flex',
						'--align-items': 'center',
						'--gap': spacing.sm,
						'--min-width': '0',
						'--flex': 1,
						'--overflow-x': 'auto',
						'--font-size': '13px',
						'--{&_a}_color': colors.text,
						'--{&_a}_text-underline-offset': '3px',
						'--{&_a}_text-decoration-color': colors.border,
						'--{&_a:hover}_text-decoration-color': 'currentColor',
						'--max-600_order': 3,
						'--max-600_flex-basis': '100%',
					})}
				>
					{chain.map((item, index) => (
						<span
							key={item.id}
							{...css({
								'--display': 'inline-flex',
								'--gap': spacing.sm,
								'--align-items': 'center',
								'--min-width': '0',
								'--max-width':
									index === chain.length - 1 ? '100%' : 'min(180px, 45vw)',
								'--flex-shrink': index === chain.length - 1 ? 1 : 0,
							})}
						>
							{index > 0 && (
								<span
									{...css({ '--color': colors.textMuted, '--display': 'flex' })}
								>
									<ShareIcon kind="chevron" />
								</span>
							)}
							{index === chain.length - 1 ? (
								<span
									aria-current="page"
									{...css({
										'--white-space': 'nowrap',
										'--overflow': 'hidden',
										'--text-overflow': 'ellipsis',
									})}
								>
									{item.name}
								</span>
							) : (
								<SiteLink
									href={href(item.id)}
									title={item.name}
									{...css({
										'--min-width': '0',
										'--white-space': 'nowrap',
										'--overflow': 'hidden',
										'--text-overflow': 'ellipsis',
									})}
								>
									{item.name}
								</SiteLink>
							)}
						</span>
					))}
				</nav>
				<div
					{...css({
						'--display': 'flex',
						'--gap': spacing.xs,
						'--align-items': 'center',
						'--margin-left': 'auto',
					})}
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
				{...css({
					'--flex': 1,
					'--min-height': '0',
					'--overflow': 'auto',
					'--display': 'flex',
					'--flex-direction': 'column',
				})}
			>
				{directory ? (
					<div
						{...css(stackCss('lg'), {
							'--width': '100%',
							'--max-width': '1040px',
							'--box-sizing': 'border-box',
							'--margin-inline': 'auto',
							'--padding': `clamp(${spacing.md}, 4vw, ${spacing.xl}) clamp(${spacing.md}, 4vw, ${spacing.lg})`,
						})}
					>
						<div
							{...css({
								'--display': 'flex',
								'--gap': spacing.md,
								'--align-items': 'center',
							})}
						>
							<ShareIcon kind="folder" />
							<h1
								{...css({
									'--margin': 0,
									'--min-width': '0',
									'--overflow-wrap': 'anywhere',
									'--font-size': '26px',
								})}
							>
								{file.name}
							</h1>
						</div>
						<div {...css({ '--display': 'grid', '--gap': 0 })}>
							{items.length === 0 ? (
								<WorkspaceEmptyFolder />
							) : (
								items.map((item) => (
									<SiteLink
										key={item.id}
										href={href(item.id)}
										{...css({
											'--display': 'flex',
											'--gap': spacing.md,
											'--align-items': 'center',
											'--padding': `${spacing.md} ${spacing.sm}`,
											'--border-bottom': `1px solid ${colors.borderSubtle}`,
											'--font-size': '14px',
											'--color': colors.text,
											'--text-decoration': 'none',
											'--hover_background': colors.borderSubtle,
											'--focus-visible_outline': `2px solid ${colors.primary}`,
										})}
									>
										<span
											{...css({
												'--display': 'flex',
												'--color': colors.textMuted,
											})}
										>
											<ShareIcon
												kind={
													item.mediaType === workspaceDirectoryMediaType
														? 'folder'
														: 'file'
												}
											/>
										</span>
										<span
											{...css({
												'--flex': 1,
												'--min-width': '0',
												'--overflow-wrap': 'anywhere',
											})}
										>
											{item.name}
										</span>
										<ShareIcon kind="chevron" />
									</SiteLink>
								))
							)}
						</div>
						<p
							{...css({
								'--color': colors.textMuted,
								'--font-size': '12px',
								'--margin': 0,
							})}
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
								{...css({
									'--max-width': '880px',
									'--width': '100%',
									'--box-sizing': 'border-box',
									'--padding': `${spacing.md} ${spacing.xl} ${spacing.xl}`,
									'--margin-inline': 'auto',
									'--display': 'grid',
									'--gap': spacing.xs,
								})}
							>
								{items.map((item) => (
									<SiteLink
										key={item.id}
										href={href(item.id)}
										{...css(shareActionCss, {
											'--justify-content': 'flex-start',
											'--min-width': '0',
											'--white-space': 'normal',
											'--overflow-wrap': 'anywhere',
											'--font-size': '14px',
										})}
									>
										<ShareIcon
											kind={
												item.mediaType === workspaceDirectoryMediaType
													? 'folder'
													: 'file'
											}
										/>
										{item.name}
									</SiteLink>
								))}
							</nav>
						)}
					</>
				)}
			</section>
		</div>
	)
}
export function SharedFileUnavailable() {
	return (
		<div
			{...css({
				'--min-height': 'calc(100dvh - var(--desktop-toolbar-height, 0px))',
				'--display': 'grid',
				'--place-items': 'center',
				'--background': colors.background,
				'--color': colors.text,
				'--padding': spacing.lg,
				'--box-sizing': 'border-box',
			})}
		>
			<div
				{...css(stackCss('md', 'center'), {
					'--max-width': '360px',
					'--text-align': 'center',
				})}
			>
				<span
					aria-label="Kody"
					{...css({
						'--display': 'inline-block',
						'--width': '96px',
						'--height': '28px',
					})}
					dangerouslySetInnerHTML={{
						__html: kodyLogoOutlinedSvgMarkup('currentColor'),
					}}
				/>
				<h1
					{...css({ '--font-size': '22px', '--margin': `${spacing.md} 0 0` })}
				>
					This link is unavailable
				</h1>
				<p
					{...css({
						'--font-size': '14px',
						'--line-height': 1.6,
						'--color': colors.textMuted,
						'--margin': 0,
					})}
				>
					Ask the sender for a new link or a direct invitation.
				</p>
				<Button href="/login" variant="secondary" size="sm">
					Sign in to Kody <ShareIcon kind="arrow" />
				</Button>
			</div>
		</div>
	)
}
