/** @jsxImportSource @emotion/react */
import { useQuery } from '@tanstack/react-query'
import { youtubeStartSeconds } from '#universal/youtube-watch.ts'
import { readChatLinkPreview } from '#start/server/chat'
import type {
	ChatLinkMetadata,
	ChatPreviewTarget,
} from '#universal/chat-links.ts'
import type { ChatRoomSummary } from '#universal/kody-chat.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { renderIcon } from '../../components/icon.tsx'
import { ProviderIcon } from '../../components/provider-icons.tsx'
import { usePageSectionVisibility } from '../../components/page-section.tsx'
import { YouTubeLightPlayer } from '../../components/youtube-light-player.tsx'
import { useMatchedPageScope } from '../../use-matched-page-scope.ts'
import { clipped, muted } from './shared.tsx'

const clamp = (lines: number) => ({
	minWidth: 0,
	display: '-webkit-box',
	WebkitLineClamp: lines,
	WebkitBoxOrient: 'vertical' as const,
	overflow: 'hidden',
	overflowWrap: 'anywhere' as const,
})

function labelFor(target: ChatPreviewTarget, url: URL) {
	switch (target.kind) {
		case 'x':
			return 'Post on X'
		case 'youtube':
			return 'YouTube'
		case 'github': {
			const [, owner, repo, kind, n] = url.pathname.split('/')
			const label =
				kind === 'pull'
					? 'Pull request'
					: kind === 'issues'
						? 'Issue'
						: kind === 'discussions'
							? 'Discussion'
							: null
			return label
				? label + ' #' + n + ' · ' + owner + '/' + repo
				: owner + '/' + repo
		}
		case 'web':
			return url.hostname
	}
}

// Bound simultaneous lookups when a long thread is opened or scrolled
// quickly. Query keys contain only viewer and message coordinates.
const fetching = new Set<Promise<unknown>>()
async function loadPreview(
	data: Parameters<typeof readChatLinkPreview>[0]['data'],
	signal: AbortSignal,
) {
	while (fetching.size >= 3) await Promise.race(fetching)
	signal.throwIfAborted()
	const request = readChatLinkPreview({
		data,
		signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
	})
	const done = request.then(
		() => undefined,
		() => undefined,
	)
	fetching.add(done)
	try {
		return await request
	} finally {
		fetching.delete(done)
	}
}

export function ChatLinkCard({
	room,
	sequence,
	slot,
	viewer,
	href,
	target,
}: {
	room: ChatRoomSummary
	sequence: number
	slot: number
	viewer: string
	href: string
	target: ChatPreviewTarget
}) {
	const { actorKey } = useMatchedPageScope()
	const { observeSection, shouldLoad } = usePageSectionVisibility()
	const { data, isPending } = useQuery({
		queryKey: [
			'chat-link-preview',
			actorKey,
			viewer,
			room.orgSlug,
			room.id,
			sequence,
			slot,
			href,
		],
		queryFn: ({ signal }) =>
			loadPreview(
				{ orgSlug: room.orgSlug, room_id: room.id, sequence, slot },
				signal,
			),
		enabled: shouldLoad,
		meta: { actorKey },
		staleTime: (query) => (query.state.data ? 15 * 60_000 : 60_000),
		gcTime: 60_000,
		retry: false,
		retryOnMount: false,
	})
	return (
		<PreviewCard
			href={href}
			target={target}
			data={data}
			isPending={isPending}
			observeSection={observeSection}
		/>
	)
}

// Reserve the same space while sending. Only a committed message can fetch
// metadata or start a player that won't disappear when the receipt arrives.
export function PreviewCard({
	href,
	target,
	outgoing = false,
	data,
	isPending,
	observeSection,
}: {
	href: string
	target: ChatPreviewTarget
	outgoing?: boolean
	data?: ChatLinkMetadata | null
	isPending?: boolean
	observeSection?: ReturnType<typeof usePageSectionVisibility>['observeSection']
}) {
	const url = new URL(target.url)
	const label = labelFor(target, url)
	const post = target.kind === 'x'
	const video = target.kind === 'youtube' ? target.videoId : undefined
	const repoHome =
		target.kind === 'github' &&
		url.pathname.split('/').filter(Boolean).length === 2
	const site =
		target.kind === 'web' &&
		data?.site &&
		data.site.toLowerCase() !== url.hostname
			? url.hostname + ' · ' + data.site
			: repoHome
				? 'GitHub repository'
				: target.kind === 'github'
					? 'GitHub · ' + label
					: label
	const author = url.pathname.split('/')[1]
	const fallback = post
		? author?.toLowerCase() === 'i'
			? 'View post on X'
			: '@' + author
		: video
			? 'Play on YouTube'
			: url.pathname === '/'
				? url.hostname
				: url.pathname.slice(1)
	const title = repoHome ? label : data?.title || fallback
	const image = data?.image
	const thumbnail = !video && image
	const withSummary =
		!video && !!data?.description && data.description !== title
	return (
		<div
			ref={observeSection}
			data-chat-link={target.kind}
			aria-busy={isPending || undefined}
			css={{
				boxSizing: 'border-box',
				marginBlock: spacing.xs,
				background: colors.surface,
				border: '1px solid ' + colors.borderSubtle,
				borderRadius: radius.lg,
				overflow: 'hidden',
				width: '100%',
				maxWidth: video ? '32rem' : '30rem',
				minWidth: 0,
				'&:focus-within, &:hover': { borderColor: colors.primary },
			}}
		>
			{video ? (
				<div
					css={{
						aspectRatio: '16 / 9',
						position: 'relative',
						backgroundColor: outgoing ? colors.borderSubtle : '#000',
					}}
				>
					{outgoing ? null : (
						<YouTubeLightPlayer
							videoId={video}
							startSeconds={youtubeStartSeconds(href)}
							title={data?.title || 'YouTube video'}
							poster={image ?? null}
						/>
					)}
				</div>
			) : null}
			<a
				href={href}
				target="_blank"
				rel="noopener noreferrer nofollow ugc"
				css={{
					display: 'grid',
					gridTemplateColumns: thumbnail
						? 'minmax(0,1fr) 40%'
						: 'minmax(0,1fr)',
					color: colors.text,
					textDecoration: 'none',
					boxSizing: 'border-box',
					height: video ? '5.65rem' : post ? '11.75rem' : '8.4rem',
					'&:focus-visible': { outlineOffset: -3 },
					'&:hover strong': { textDecoration: 'underline' },
				}}
			>
				<span
					css={{
						display: 'grid',
						gridTemplateColumns: 'minmax(0, 1fr)',
						alignContent: 'center',
						minWidth: 0,
						padding: spacing.md,
						gap: spacing.xs,
						overflow: 'hidden',
					}}
				>
					<span
						css={{
							...muted,
							fontSize: typography.fontSize.xs,
							display: 'flex',
							alignItems: 'center',
							gap: spacing.xs,
						}}
					>
						{target.kind === 'github' || post ? (
							<ProviderIcon providerId={target.kind} size="0.88rem" />
						) : null}
						<bdi css={clipped}>{site}</bdi>
						{renderIcon('arrow-up-right', { size: '0.8rem' })}
					</span>
					<strong
						dir="auto"
						css={{
							...clamp(withSummary && post ? 1 : 2),
							fontSize: '0.95rem',
							lineHeight: 1.3,
						}}
					>
						{title}
					</strong>
					{withSummary ? (
						<span
							dir="auto"
							css={{
								...muted,
								...clamp(post ? 6 : 2),
								lineHeight: 1.35,
								color: post ? colors.text : colors.textMuted,
							}}
						>
							{data.description}
						</span>
					) : null}
				</span>
				{thumbnail ? (
					<span
						css={{
							display: 'grid',
							alignItems: 'center',
							paddingInlineEnd: spacing.sm,
							minHeight: 0,
						}}
					>
						<img
							src={thumbnail}
							alt=""
							width={180}
							height={128}
							decoding="async"
							css={{
								display: 'block',
								width: '100%',
								height: 'auto',
								maxHeight: '7.25rem',
								objectFit: 'contain',
								borderRadius: radius.sm,
							}}
						/>
					</span>
				) : null}
			</a>
		</div>
	)
}
