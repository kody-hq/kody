/** @jsxImportSource @emotion/react */
import { useResourceLifetime } from '../lib/primitives.ts'
import {
	presentationMemberAudienceToken,
	type PresentationMediaState,
} from '#universal/presentation-session.ts'
import { createFileRoute, useRouter } from '@tanstack/react-router'
import { lazy, Suspense, useState, useRef } from 'react'
import {
	loadPublicFile,
	loadPublicPresentationPosition,
} from '#start/server/public-files'
import {
	PublicFileShell,
	SharedFileUnavailable,
} from '../pages/public-file-shell.tsx'
import {
	workspacePageMediaType,
	type PageFileReference,
	workspaceDirectoryMediaType,
} from '#universal/workspace-page.ts'
import { workspacePresentationMediaType } from '#universal/workspace-presentation.ts'
import { workspaceWorkbookMediaType } from '#universal/workspace-workbook.ts'
import { WorkspacePresentationView } from '../pages/workspace-presentation-view.tsx'
import { SyncedPageBlock } from '../pages/synced-page-block.tsx'
import { WorkspaceWorkbookGrid } from '../pages/lazy-workspace-workbook-grid.tsx'
import { parseUuid } from '#universal/uuid.ts'
import { fileIdSchema } from '#universal/files.ts'
import { parseWorkbookRangeLink } from '#universal/workbook-range-link.ts'
import { FileViewer } from '../pages/file-viewers/file-viewer.tsx'
import {
	HtmlPreview,
	readHtmlPreviewAsset,
} from '../pages/file-viewers/html-file-viewer.tsx'
import { CsvPreview } from '../pages/file-viewers/csv-file-viewer.tsx'
import { LoadingIndicator } from '../components/loading-indicator.tsx'
import { SiteLink } from '../components/site-link.tsx'
import { PageSection } from '../components/page-section.tsx'
import { createPageQuery } from '../page-query.ts'
import {
	workspaceMarkdownCss,
	workspaceProse,
} from '../pages/workspace-prose.ts'
import { spacing, typography } from '#universal/styles/tokens.ts'
import { fileDocumentHead } from '#universal/document-head.ts'
import { documentHead } from '../components/document-head.ts'
const PageEditor = lazy(() =>
	import('../pages/workspace-page-editor.tsx').then((module) => ({
		default: module.WorkspacePageEditor,
	})),
)
const Markdown = lazy(
	() => import('../pages/file-viewers/markdown-file-viewer.tsx'),
)
/** A damaged link must fail, never open a different page of the share. */
const damagedId = 'damaged'
function searchUuid(value: unknown) {
	if (value === undefined) return
	return parseUuid(value) ?? damagedId
}
function wellFormedLink(
	params: { rootId: string; token: string },
	deps: { item?: string; sessionId?: string; cursor?: string },
) {
	return (
		deps.item !== damagedId &&
		deps.cursor !== damagedId &&
		deps.sessionId !== damagedId &&
		fileIdSchema.safeParse(params.rootId).success &&
		(/^[a-f0-9]{64}$/.test(params.token) ||
			params.token === presentationMemberAudienceToken)
	)
}
export const Route = createFileRoute('/shared-files/$orgSlug/$rootId/$token')({
	staticData: {
		sessionVerification: 'page-data',
		shell: { mode: 'standalone', gutters: 'page' },
	},
	preload: false,
	staleTime: 0,
	validateSearch: (
		search: Record<string, unknown>,
	): {
		item?: string
		use?: boolean
		session?: string
		invite?: boolean
		cursor?: string
	} => ({
		item: searchUuid(search.item),
		cursor:
			search.cursor === undefined
				? undefined
				: typeof search.cursor === 'string' &&
					  search.cursor.length > 0 &&
					  search.cursor.length <= 2048
					? search.cursor
					: damagedId,
		use: search.use === undefined ? undefined : Boolean(search.use),
		session: searchUuid(search.session),
		invite: search.invite === undefined ? undefined : Boolean(search.invite),
	}),
	loaderDeps: ({ search }) => ({
		item: search.item,
		cursor: search.cursor,
		sessionId: search.session,
		invite: search.invite,
	}),
	loader: ({ params, deps }) =>
		// A cut-off or mistyped link is an unavailable link, not a crash.
		wellFormedLink(params, deps)
			? loadPublicFile({
					data: {
						...params,
						itemId: deps.item,
						cursor: deps.cursor,
						sessionId: deps.sessionId,
						invite: deps.invite,
					},
				})
			: { ok: false as const },
	head: ({ loaderData }) => ({
		meta: [
			...documentHead(
				fileDocumentHead(
					loaderData?.ok ? loaderData.file.name : undefined,
					loaderData && !loaderData.ok ? 'Link unavailable' : 'Shared file',
				),
			).meta,
			{ name: 'referrer', content: 'no-referrer' },
			{ name: 'robots', content: 'noindex,nofollow' },
		],
	}),
	component: SharedFile,
})
type Result = Awaited<ReturnType<typeof loadPublicFile>>
const publicFileEmbedQuery = createPageQuery(
	'loadPublicFileEmbed',
	async ({
		data,
		signal,
	}: {
		data: { orgSlug: string; rootId: string; token: string; itemId: string }
		signal: AbortSignal
	}): Promise<Result> => {
		try {
			return await loadPublicFile({ data, signal })
		} catch {
			return { ok: false }
		}
	},
)
function SharedFile() {
	const result = Route.useLoaderData(),
		params = Route.useParams()
	const search = Route.useSearch()
	if (!result.ok) return <SharedFileUnavailable />
	if ('liveOnly' in result) return <PublicPresentation file={result.file} />
	return (
		<PublicFileShell
			scope={params}
			file={result.file}
			files={result.files}
			paged={Boolean(search.cursor)}
			nextCursor={result.nextCursor}
			openUse={search.use}
		>
			{result.file.mediaType === workspacePageMediaType && (
				<h1
					css={{
						fontSize: 32,
						fontWeight: 700,
						letterSpacing: '-0.03em',
						maxWidth: workspaceProse.width,
						width: '100%',
						boxSizing: 'border-box',
						padding: `${spacing.xl} ${spacing.xl} 0`,
						margin: `0 auto ${spacing.md}`,
					}}
				>
					{result.file.name}
				</h1>
			)}
			<PublicPreview result={result} depth={0} />
		</PublicFileShell>
	)
}

function PublicEmbed({
	id,
	depth,
	reference,
}: {
	id: string
	depth: number
	reference?: PageFileReference
}) {
	const { orgSlug, rootId, token } = Route.useParams()
	return (
		<PageSection
			query={{
				...publicFileEmbedQuery(null, { orgSlug, rootId, token, itemId: id }),
				refetchOnWindowFocus: false,
			}}
			label="Embedded file"
			minBlockSize={240}
			placeholder={
				<div
					css={{
						minHeight: 240,
						display: 'flex',
						alignItems: 'center',
						justifyContent: 'center',
					}}
					aria-busy="true"
				>
					<LoadingIndicator label="Loading file" />
				</div>
			}
		>
			{(result) => (
				<div css={{ minHeight: 240, display: 'flex', flexDirection: 'column' }}>
					{result.ok ? (
						reference?.sourceBlockId ? (
							result.file.mediaType === workspacePageMediaType ? (
								<SyncedPageBlock
									content={result.file.content}
									blockId={reference.sourceBlockId}
								/>
							) : (
								<span>Source block unavailable</span>
							)
						) : (
							<PublicPreview
								result={result}
								depth={depth}
								reference={reference}
							/>
						)
					) : (
						<span>File unavailable</span>
					)}
				</div>
			)}
		</PageSection>
	)
}
function PublicPresentation({
	file,
}: {
	file: Extract<Result, { ok: true }>['file']
}) {
	const router = useRouter()
	const { orgSlug, rootId, token } = Route.useParams()
	const { session: sessionId, invite } = Route.useSearch()
	const [sessionStatus, setSessionStatus] = useState<
		'live' | 'reconnecting' | 'ended'
	>()
	const [updatedFile, setUpdatedFile] = useState<typeof file>()
	const revision = useRef(file.revisionId)
	const [position, setPosition] = useState<{
		slideId: string | null
		fragment?: number
		media?: PresentationMediaState
		mediaElapsedMs?: number
	} | null>(null)
	const [unavailable, setUnavailable] = useState(false)
	useResourceLifetime(() => {
		if (!sessionId) return () => {}
		let active = true
		let finished = false
		let socket: WebSocket | undefined
		let retry: ReturnType<typeof setTimeout>
		let delay = 200
		let checkedAccess = false
		type Snapshot = Extract<
			Awaited<ReturnType<typeof loadPublicPresentationPosition>>,
			{ status: 'live' | 'reconnecting' | 'ended' }
		>
		function markUnavailable() {
			finished = true
			setUnavailable(true)
			void router.invalidate({ filter: (match) => match.routeId === Route.id })
		}
		function apply(snapshot: Snapshot) {
			setSessionStatus(snapshot.status)
			if (snapshot.deck) {
				revision.current = snapshot.deck.revisionId
				setUpdatedFile(snapshot.deck)
			}
			setPosition(snapshot.position)
			finished = snapshot.status === 'ended'
		}
		function connect(id: string) {
			const url = new URL(
				`/file-session/${encodeURIComponent(orgSlug)}/${file.id}`,
				location.origin,
			)
			url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
			url.searchParams.set('session', id)
			url.searchParams.set('root', rootId)
			url.searchParams.set('audience', token)
			if (invite) url.searchParams.set('invite', '1')
			if (revision.current) url.searchParams.set('revision', revision.current)
			const connection = new WebSocket(url)
			socket = connection
			let received = false
			connection.onmessage = (event) => {
				if (!active || finished) return
				const snapshot = JSON.parse(event.data) as
					| Snapshot
					| { unavailable: true }
				if ('unavailable' in snapshot) {
					markUnavailable()
					connection.close()
					return
				}
				received = true
				checkedAccess = false
				delay = 200
				apply(snapshot)
			}
			connection.onclose = async (event) => {
				if (!active || finished) return
				if (event.code === 4003) {
					markUnavailable()
					return
				}
				setSessionStatus((status) => (status ? 'reconnecting' : status))
				// Upgrade failures don't expose their HTTP status to WebSocket clients.
				// Check access once on a failed handshake before trying again.
				if (!received && !checkedAccess) {
					checkedAccess = true
					try {
						const result = await loadPublicPresentationPosition({
							data: {
								orgSlug,
								rootId,
								token,
								itemId: file.id,
								sessionId: id,
								invite,
								knownRevision: revision.current ?? undefined,
							},
						})
						if (!active) return
						if (!result.ok) {
							markUnavailable()
							return
						}
						if ('status' in result && result.status === 'ended') {
							apply(result)
							return
						}
					} catch {
						if (!active) return
					}
				}
				retry = setTimeout(() => connect(id), delay)
				delay = Math.min(5000, delay * 2)
			}
		}
		connect(sessionId)
		return () => {
			active = false
			clearTimeout(retry)
			socket?.close()
		}
	}, [router, orgSlug, rootId, token, file.id, sessionId, invite])

	if (unavailable) return <SharedFileUnavailable />
	if (sessionId && !sessionStatus)
		return <LoadingIndicator label="Joining presentation" />
	if (sessionStatus === 'ended') {
		const deck = new URLSearchParams({ item: file.id })
		return (
			<p role="status">
				This live session has ended.{' '}
				{!invite && (
					<a
						href={
							token === presentationMemberAudienceToken
								? `/@${orgSlug}/-/files?file=${file.id}`
								: `/shared-files/${orgSlug}/${rootId}/${token}?${deck}`
						}
					>
						Open deck
					</a>
				)}
			</p>
		)
	}
	return (
		<>
			{sessionStatus === 'reconnecting' && (
				<small role="status">Presenter reconnecting</small>
			)}
			<WorkspacePresentationView
				orgSlug={orgSlug}
				dataRevision={
					revision.current
						? { fileId: file.id, id: revision.current }
						: undefined
				}
				content={updatedFile?.content ?? file.content}
				publicAssetScope={
					token === presentationMemberAudienceToken
						? undefined
						: { rootId, token, sessionId, deckId: file.id, invite }
				}
				name={updatedFile?.name ?? file.name}
				publicFollow={
					sessionId
						? {
								enabled: true,
								slideId: position?.slideId ?? null,
								fragment: position?.fragment,
								media: position?.media,
								mediaElapsedMs: position?.mediaElapsedMs,
							}
						: undefined
				}
			/>
		</>
	)
}

function PublicPreview({
	result,
	depth,
	reference,
}: {
	result: Extract<Result, { ok: true }>
	depth: number
	reference?: PageFileReference
}) {
	const params = Route.useParams(),
		file = result.file
	const assetBase = `/shared-file-assets/${params.orgSlug}/${params.rootId}/${params.token}`
	const src = `${assetBase}/${file.id}`
	if (file.mediaType === workspacePresentationMediaType)
		return <PublicPresentation key={file.id} file={file} />
	if (file.mediaType === workspaceWorkbookMediaType)
		return (
			<WorkspaceWorkbookGrid
				key={file.id}
				name={file.name}
				content={file.content}
				embedded={depth > 0}
				rangeLink={reference?.workbookRange}
				filterViewId={reference?.workbookFilterView}
				sheetLink={parseWorkbookRangeLink(reference?.workbookRange)?.sheetId}
			/>
		)
	if (file.mediaType === workspaceDirectoryMediaType) return null
	if (file.mediaType === workspacePageMediaType)
		return (
			<div
				css={{
					width: '100%',
					marginInline: 'auto',
					padding: depth ? 0 : '0 28px 28px',
					boxSizing: 'border-box',
				}}
			>
				<Suspense fallback={<LoadingIndicator label="Loading page" />}>
					<PageEditor
						content={file.content}
						files={[]}
						renderFile={(id, reference) =>
							depth < 3 ? (
								<PublicEmbed id={id} depth={depth + 1} reference={reference} />
							) : (
								<SiteLink
									href={`/shared-files/${params.orgSlug}/${params.rootId}/${params.token}?item=${id}${reference?.sourceBlockId ? '#block-' + reference.sourceBlockId : ''}`}
								>
									Open file
								</SiteLink>
							)
						}
					/>
				</Suspense>
			</div>
		)
	if (file.encoding !== 'base64' && file.mediaType === 'text/html') {
		const metadata = result.files.find((item) => item.id === file.id)
		return (
			<HtmlPreview
				key={src + ':' + (metadata?.parentId ?? '')}
				orgSlug={params.orgSlug}
				content={file.content}
				inline={depth > 0}
				fill={depth === 0}
				resolveAsset={async (path) =>
					metadata?.parentId
						? readHtmlPreviewAsset(
								`${src}?relative=${encodeURIComponent(path)}`,
								'omit',
							)
						: null
				}
			/>
		)
	}
	if (file.encoding !== 'base64' && file.mediaType === 'text/csv')
		return depth ? (
			<CsvPreview content={file.content} />
		) : (
			<div
				css={{
					// The same side gutter as the header above, at both widths.
					padding: spacing.lg,
					'@media(max-width:600px)': { padding: spacing.md },
				}}
			>
				<CsvPreview content={file.content} />
			</div>
		)
	if (file.encoding !== 'base64' && file.mediaType === 'text/markdown')
		return (
			<article
				css={{
					...workspaceMarkdownCss,
					maxWidth: workspaceProse.width,
					width: '100%',
					marginInline: 'auto',
					padding: spacing.lg,
					boxSizing: 'border-box',
				}}
			>
				<Suspense fallback={<LoadingIndicator label="Loading document" />}>
					<Markdown content={file.content} />
				</Suspense>
			</article>
		)
	if (file.encoding !== 'base64' && file.mediaType.startsWith('text/'))
		return (
			<pre
				css={{
					margin: 0,
					// The same side gutter as the header above, at both widths.
					padding: spacing.lg,
					'@media(max-width:600px)': { padding: spacing.md },
					fontFamily: typography.fontFamilyMono,
					fontSize: typography.fontSize.sm,
					lineHeight: 1.6,
					whiteSpace: 'pre-wrap',
					overflowWrap: 'anywhere',
				}}
			>
				{file.content}
			</pre>
		)
	return (
		<div
			css={{
				flex: 1,
				minHeight: depth ? 240 : '70vh',
				display: 'flex',
				flexDirection: 'column',
			}}
		>
			<FileViewer
				orgSlug={params.orgSlug}
				fileId={file.id}
				revisionId={null}
				name={file.name}
				mediaType={file.mediaType}
				content={file.encoding === 'base64' ? undefined : file.content}
				assetUrl={src}
				inline={depth > 0}
				// The page header has the download; an embed has no header of its own.
				hideDownload={depth === 0}
			/>
		</div>
	)
}
