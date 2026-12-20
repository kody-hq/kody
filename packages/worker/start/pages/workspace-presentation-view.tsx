import { css, type TokenamiProperties } from '@tokenami/css'
import {
	useResourceLifetime,
	useExternalInstanceSync,
} from '../lib/primitives.ts'
import { Button } from '../components/button.tsx'

import { downloadBlob } from '#client/download-blob.ts'
import {
	hasPowerPointSlideFrames,
	isPowerPointSlideHtml,
} from '#universal/powerpoint-slide-html.ts'
import { readPresentationSlideLayout } from '#universal/presentation-slide-layouts.ts'
import { writeClipboardText } from '#client/clipboard.ts'
import {
	lazy,
	Suspense,
	useCallback,
	useId,
	useRef,
	useState,
	type ReactNode,
} from 'react'
import type {
	CommentAnchor,
	FilePresence,
} from '#universal/file-collaboration.ts'
import { spacing, colors, typography } from '#universal/styles/tokens.ts'
import { fileAssetUrl } from '#universal/file-assets.ts'
import { htmlTimelineMaxBytes } from '#universal/html-preview.ts'
import { HtmlPreview } from './file-viewers/html-file-viewer.tsx'
import {
	presentationRevealIds,
	type PresentationSlideOperation,
	resolvePresentationReveal,
	readWorkspacePresentation,
} from '#universal/workspace-presentation.ts'

import {
	presentationMemberAudienceToken,
	type PresentationMediaState,
} from '#universal/presentation-session.ts'
import {
	captureWorkspacePresentationFrame,
	loadWorkspacePresentationData,
	setWorkspacePresentationSession,
} from '#start/server/presentation-session'
import { readFileRevision } from '#start/server/files'
import { readFilePermissions } from '#start/server/file-permissions'
import { ControlTooltip } from '../components/control-tooltip.tsx'
import { renderIcon } from '../components/icon.tsx'
import { PresentationSpeakerNotes } from './presentation-speaker-notes.tsx'
import { nativePresentationComposition } from '#universal/native-presentation-composition.ts'
import { HyperframesPlayback } from './hyperframes-playback.tsx'
import { PresentationSlideRail } from './presentation-slide-rail.tsx'

const PresentationPrintDialog = lazy(() =>
	import('./presentation-print-dialog.tsx').then(
		({ PresentationPrintDialog }) => ({ default: PresentationPrintDialog }),
	),
)

const controlCss: TokenamiProperties = {
	'--height': '32px',
	'--min-height': '32px',
	'--box-sizing': 'border-box',
	'--flex-shrink': 0,
	'--box-shadow': 'none',
	'--can-hover_enabled-hover_background': colors.borderSubtle,
	'--pressed_background': colors.primarySoft,
	'--pressed_color': colors.primaryText,
}

const iconControlCss: TokenamiProperties = css(controlCss, {
	'--width': '32px',
	'--padding': 0,
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--justify-content': 'center',
}).style

function PresentationAction({
	label,
	tooltip = label,
	showTooltip,
	alignEnd,
	children,
	href,
	onClick,
	disabled,
	pressed,
}: {
	label: string
	tooltip?: string
	showTooltip?: boolean
	alignEnd?: boolean
	children: ReactNode
	href?: string
	onClick?: () => void
	disabled?: boolean
	pressed?: boolean
}) {
	const trigger = href ? (
		<Button
			variant="ghost"
			reloadDocument
			{...css(iconControlCss, alignEnd && { '--margin-left': 'auto' })}
			aria-label={label}
			href={href}
			target="_blank"
			rel="noopener noreferrer"
		>
			{children}
		</Button>
	) : (
		<Button
			variant="ghost"
			type="button"
			{...css(iconControlCss, alignEnd && { '--margin-left': 'auto' })}
			aria-label={label}
			aria-pressed={pressed}
			disabled={disabled}
			onClick={onClick}
		>
			{children}
		</Button>
	)
	return (
		<ControlTooltip trigger={trigger} forceOpen={showTooltip}>
			{tooltip}
		</ControlTooltip>
	)
}

type PresentationCommentAnchor = Extract<
	CommentAnchor,
	{ kind: 'presentation' }
>

const minNotesHeight = 128
const minSlideHeight = 96
const resizeHandleHeight = 12

export function WorkspacePresentationView({
	content,
	name,
	orgSlug,
	showNotes = false,
	onNoteChange,
	onSlideEdit,
	fileId,
	onShare,
	onComment,
	commentJump,
	presenters = [],
	onPresent,
	publicFollow,
	publicAssetScope,
	dataRevision,
}: {
	content: string
	name: string
	orgSlug: string
	publicFollow?: {
		enabled: boolean
		slideId: string | null
		fragment?: number
		media?: PresentationMediaState
		mediaElapsedMs?: number
	}
	publicAssetScope?: {
		rootId: string
		token: string
		sessionId?: string
		deckId?: string
		invite?: boolean
	}
	dataRevision?: { fileId: string; id: string }
	showNotes?: boolean
	onNoteChange?: (slideId: string, fragment: number, text: string) => void
	onSlideEdit?: (operation: PresentationSlideOperation) => void
	fileId?: string
	onShare?: () => void
	onComment?: (anchor: PresentationCommentAnchor) => void
	commentJump?: { anchor: PresentationCommentAnchor }
	presenters?: Array<FilePresence>
	onPresent?: (slideId: string | undefined, fragment?: number) => void
}) {
	const [slideId, setSlideId] = useState<string>()
	const [railOpen, setRailOpen] = useState(false)
	const [exporting, setExporting] = useState(false)
	const [printDeck, setPrintDeck] = useState<{
		deck: ReturnType<typeof readWorkspacePresentation>
		timeline?: string
		data?: import('#universal/workspace-presentation.ts').PresentationAudienceData
	}>()
	const [reveal, setReveal] = useState<{
		index: number
		slideId?: string
		id?: string
	}>({ index: 0 })
	const setFragment = useCallback(
		(
			index: number,
			slide?: ReturnType<typeof readWorkspacePresentation>['slides'][number],
		) => {
			setReveal({
				index,
				slideId: slide?.id,
				id: slide && presentationRevealIds(slide)[index],
			})
		},
		[],
	)
	const [live, setLive] = useState<{
		id: string
		content: string
		revisionId: string
	}>()
	const presenting = Boolean(live)
	const [startingLive, setStartingLive] = useState(false)
	const canResumePresentation = Boolean(onPresent)
	const sessionKey = fileId ? `kody-live:${orgSlug}:${fileId}` : undefined
	useResourceLifetime(() => {
		if (!fileId || !sessionKey || !canResumePresentation) return () => {}
		const id = sessionStorage.getItem(sessionKey)
		if (!id) return () => {}
		let active = true
		void setWorkspacePresentationSession({
			data: { orgSlug, fileId, id, command: 'resume' },
		}).then(
			({ session, content }) => {
				if (!active || content === undefined) return
				setSlideId(session.slideId)
				setFragment(session.fragment)
				setLive({ id, content, revisionId: session.revisionId })
				if (session.invitationHash)
					setInvitationLink(
						sessionStorage.getItem(sessionKey + ':invite') ?? undefined,
					)
			},
			() => {
				if (active) sessionStorage.removeItem(sessionKey)
			},
		)
		return () => {
			active = false
		}
	}, [orgSlug, fileId, sessionKey, canResumePresentation, setFragment])
	const [muted, setMuted] = useState(!showNotes)
	const [media, setMedia] = useState<PresentationMediaState>()
	const [audienceLink, setAudienceLink] = useState<string>()
	const [invitationLink, setInvitationLink] = useState<string>()
	const [copiedInvitation, setCopiedInvitation] = useState<{ link: string }>()
	const invitationCopied =
		copiedInvitation !== undefined && copiedInvitation.link === invitationLink
	useResourceLifetime(() => {
		if (!copiedInvitation) return () => {}
		const timer = window.setTimeout(() => setCopiedInvitation(undefined), 2500)
		return () => window.clearTimeout(timer)
	}, [copiedInvitation])
	const [updatingInvitation, setUpdatingInvitation] = useState(false)
	async function toggleInvitation() {
		if (!live || !fileId || !sessionKey || updatingInvitation) return
		setUpdatingInvitation(true)
		const token = Array.from(
			crypto.getRandomValues(new Uint8Array(32)),
			(value) => value.toString(16).padStart(2, '0'),
		).join('')
		try {
			await setWorkspacePresentationSession({
				data: {
					orgSlug,
					fileId,
					id: live.id,
					command: invitationLink ? 'revoke-invite' : 'invite',
					invitationToken: invitationLink ? undefined : token,
				},
			})
			const link = invitationLink
				? undefined
				: new URL(
						`/shared-files/${encodeURIComponent(orgSlug)}/${fileId}/${token}?session=${live.id}&invite=1`,
						location.origin,
					).href
			if (link) sessionStorage.setItem(sessionKey + ':invite', link)
			else sessionStorage.removeItem(sessionKey + ':invite')
			setInvitationLink(link)
			setError('')
		} catch {
			setError('Could not update the session invitation.')
		} finally {
			setUpdatingInvitation(false)
		}
	}
	const [copiedAt, setCopiedAt] = useState<number>()
	const copied = copiedAt !== undefined
	useResourceLifetime(() => {
		if (copiedAt === undefined) return () => {}
		const timer = window.setTimeout(() => setCopiedAt(undefined), 1500)
		return () => window.clearTimeout(timer)
	}, [copiedAt])
	useResourceLifetime(() => {
		if (!live || !fileId) return () => {}
		const memberLink = new URL(
			`/shared-files/${encodeURIComponent(orgSlug)}/${fileId}/${presentationMemberAudienceToken}?session=${live.id}`,
			location.origin,
		).href
		let active = true
		void (async () => {
			try {
				const info = await readFilePermissions({ data: { orgSlug, fileId } })
				if (info.ancestors.some((ancestor) => ancestor.restricted)) {
					if (active) setAudienceLink(memberLink)
					return
				}
				const parent =
					!info.publicLink && info.publicVia
						? await readFilePermissions({
								data: { orgSlug, fileId: info.publicVia.id },
							})
						: undefined
				const link = info.publicLink ?? parent?.publicLink
				if (!active) return
				if (!link) {
					setAudienceLink(memberLink)
					return
				}
				const url = new URL(link, location.origin)
				if (parent) url.searchParams.set('item', fileId)
				url.searchParams.set('follow', '1')
				if (live) url.searchParams.set('session', live.id)
				if (active) setAudienceLink(url.href)
			} catch {
				if (active) setAudienceLink(memberLink)
			}
		})()
		return () => {
			active = false
		}
	}, [orgSlug, fileId, live])
	const [following, setFollowing] = useState<string>()
	const publish = useRef(onPresent)
	useExternalInstanceSync(() => {
		publish.current = onPresent
	}, [onPresent])
	useResourceLifetime(() => () => publish.current?.(undefined), [])
	const presenter = presenters.find((person) => person.sessionId === following)
	const followedSlideId = presenter?.presentingSlideId ?? publicFollow?.slideId
	const followedFragment =
		presenter?.presentingFragment ?? publicFollow?.fragment
	useExternalInstanceSync(() => {
		if (followedSlideId) {
			setSlideId(followedSlideId)
			setFragment(followedFragment ?? 0)
		} else if (following) setFollowing(undefined)
	}, [following, followedSlideId, followedFragment, setFragment])
	const handledCommentJump = useRef<typeof commentJump>(undefined)
	useExternalInstanceSync(() => {
		if (!commentJump || commentJump === handledCommentJump.current) return
		handledCommentJump.current = commentJump
		if (publicFollow?.enabled || live) return
		const { slideId, revealId } = commentJump.anchor
		const target = readWorkspacePresentation(content).slides.find(
			({ id }) => id === slideId,
		)
		if (!target) return
		const fragment =
			revealId === undefined ? 0 : (target.revealIds?.indexOf(revealId) ?? -1)
		if (fragment < 0) return
		setFollowing(undefined)
		setSlideId(slideId)
		setFragment(fragment)
	}, [commentJump, content, live, publicFollow?.enabled, setFragment])

	const stage = useRef<HTMLDivElement>(null)
	const toolbar = useRef<HTMLDivElement>(null)
	const notesPane = useRef<HTMLDivElement>(null)
	const notesId = useId()
	const drag = useRef<{ pointer: number; y: number; height: number }>(undefined)
	const [requestedNotesHeight, setRequestedNotesHeight] = useState<number>()
	const [notesSize, setNotesSize] = useState({
		height: minNotesHeight,
		max: minNotesHeight,
	})
	const notesVisible = showNotes

	function resizeNotes(height: number) {
		setRequestedNotesHeight(
			Math.max(minNotesHeight, Math.min(notesSize.max, height)),
		)
	}

	const [revealNotice, setRevealNotice] = useState('')
	const handledHash = useRef<string>(undefined)
	useResourceLifetime(() => {
		if (publicFollow?.enabled || live) return () => {}
		const readLink = () => {
			const hash = location.hash
			if (handledHash.current === hash) return
			const params = new URLSearchParams(hash.slice(1))
			const linkedSlide = params.get('slide')
			const reveal = params.get('reveal')
			if (!linkedSlide || !reveal) {
				handledHash.current = hash
				return
			}
			try {
				const slide = readWorkspacePresentation(content).slides.find(
					(candidate) => candidate.id === linkedSlide,
				)
				handledHash.current = hash
				if (!slide) return
				const target = resolvePresentationReveal(slide, reveal)
				setSlideId(slide.id)
				setFragment(target.fragment, slide)
				if (target.missing)
					setRevealNotice(
						'That reveal was removed. You’re at the start of the slide.',
					)
			} catch {}
		}
		readLink()
		addEventListener('hashchange', readLink)
		return () => removeEventListener('hashchange', readLink)
	}, [content, live, publicFollow?.enabled, setFragment])

	const [error, setError] = useState('')
	let presentation: ReturnType<typeof readWorkspacePresentation> | undefined
	try {
		presentation = readWorkspacePresentation(live?.content ?? content)
	} catch {}
	const [liveData, setLiveData] = useState<{
		key: string
		values: Awaited<ReturnType<typeof loadWorkspacePresentationData>>
	}>()
	const dataFileId = dataRevision?.fileId ?? fileId
	const dataRevisionId = dataRevision?.id ?? live?.revisionId
	const dataKey = JSON.stringify([
		orgSlug,
		dataFileId,
		dataRevisionId,
		presentation?.dataSources,
	])
	const hasLiveData = Boolean(
		presentation?.liveDataAvailable ||
		Object.keys(presentation?.dataSources ?? {}).length,
	)
	useResourceLifetime(() => {
		const currentFile = dataFileId
		if (!hasLiveData || !currentFile) return () => {}
		let active = true
		let timer: ReturnType<typeof setTimeout>
		async function refresh(sourceDeckId: string) {
			try {
				const values = await loadWorkspacePresentationData({
					data: { orgSlug, fileId: sourceDeckId, revisionId: dataRevisionId },
				})
				if (active)
					setLiveData((previous) =>
						previous?.key === dataKey &&
						JSON.stringify(previous.values) === JSON.stringify(values)
							? previous
							: { key: dataKey, values },
					)
			} catch {
				if (active) setLiveData(undefined)
			}
			if (active) timer = setTimeout(() => void refresh(sourceDeckId), 5000)
		}
		void refresh(currentFile)
		return () => {
			active = false
			clearTimeout(timer)
		}
	}, [hasLiveData, dataFileId, dataRevisionId, dataKey, orgSlug])
	const timelineFile = presentation?.timelineFile
	const timelineUrl =
		timelineFile &&
		(publicAssetScope
			? `/shared-file-assets/${encodeURIComponent(orgSlug)}/${encodeURIComponent(publicAssetScope.rootId)}/${encodeURIComponent(publicAssetScope.token)}/${timelineFile.fileId}?revision=${timelineFile.revisionId}${publicAssetScope.sessionId && publicAssetScope.deckId ? `&session=${publicAssetScope.sessionId}&deck=${publicAssetScope.deckId}${publicAssetScope.invite ? '&invite=1' : ''}` : ''}`
			: fileAssetUrl(orgSlug, timelineFile.fileId, timelineFile.revisionId))
	const [asset, setAsset] = useState<{ url: string; content?: string }>()
	useResourceLifetime(() => {
		if (!timelineUrl) return () => {}
		const controller = new AbortController()
		void (async () => {
			try {
				const response = await fetch(timelineUrl, {
					signal: controller.signal,
				})
				const bytes = Number(response.headers.get('Content-Length'))
				if (!response.ok || !bytes || bytes > htmlTimelineMaxBytes)
					throw new Error('Timeline unavailable.')
				const content = await response.text()
				if (!controller.signal.aborted) setAsset({ url: timelineUrl, content })
			} catch {
				if (!controller.signal.aborted) setAsset({ url: timelineUrl })
			}
		})()
		return () => controller.abort()
	}, [timelineUrl])
	const timelineContent = timelineUrl
		? asset?.url === timelineUrl
			? asset.content
			: undefined
		: presentation?.timelineHtml

	const index = Math.max(
		0,
		presentation?.slides.findIndex(
			(slide) => slide.id === (followedSlideId ?? slideId),
		) ?? 0,
	)
	const slide = presentation?.slides[index]
	const hasSlide = Boolean(slide)
	const canShowRail = showNotes && !presenting && !followedSlideId
	const showRail = railOpen && canShowRail
	useResourceLifetime(() => {
		const container = stage.current
		const controls = toolbar.current
		const notes = notesPane.current
		if (!hasSlide || !notesVisible || !container || !controls || !notes)
			return () => {}
		const observer = new ResizeObserver(() => {
			const height = Math.round(notes.getBoundingClientRect().height)
			const max = Math.max(
				minNotesHeight,
				Math.floor(
					container.clientHeight -
						controls.offsetHeight -
						resizeHandleHeight -
						minSlideHeight,
				),
			)
			setNotesSize((previous) =>
				previous.height === height && previous.max === max
					? previous
					: { height, max },
			)
		})
		for (const element of [container, controls, notes])
			observer.observe(element)
		return () => observer.disconnect()
	}, [notesVisible, hasSlide])
	const lastFragment = (slide?.fragments?.length ?? 1) - 1
	const retainedFragment =
		slide && reveal.slideId === slide.id && reveal.id
			? presentationRevealIds(slide).indexOf(reveal.id)
			: -1
	const currentFragment = Math.min(
		lastFragment,
		followedSlideId
			? (followedFragment ?? 0)
			: retainedFragment < 0
				? reveal.index
				: retainedFragment,
	)
	const commentRevealId =
		lastFragment > 0 ? slide?.revealIds?.[currentFragment] : undefined
	const viewport = presentation?.viewport
	const hyperframes = timelineContent?.includes(
		'application/hyperframes-slideshow+json',
	)
	const composition = hyperframes
		? timelineContent
		: presentation && !timelineFile && timelineContent === undefined
			? nativePresentationComposition(presentation)
			: undefined
	const usesEditablePowerPoint = timelineContent
		? hasPowerPointSlideFrames(timelineContent)
		: !timelineFile &&
			presentation?.slides.every(
				(slide) =>
					!slide.sceneId &&
					(isPowerPointSlideHtml(slide.html) ||
						readPresentationSlideLayout(slide.html)),
			)
	const canDownloadPowerPoint =
		showNotes &&
		!live &&
		!publicFollow?.enabled &&
		(usesEditablePowerPoint || Boolean(composition && dataFileId))
	useResourceLifetime(() => {
		if (import.meta.env.SSR || !canDownloadPowerPoint) return () => {}
		void import('./presentation-powerpoint-export.ts').catch((error) => {
			console.warn(
				'presentation-powerpoint-export-preload-failed',
				error,
				'Download PowerPoint may wait on a cold import.',
			)
		})
		return () => {}
	}, [canDownloadPowerPoint])

	const stageRatio = viewport ? viewport.width / viewport.height : 16 / 9
	const deckData = hasLiveData
		? {
				...presentation?.audienceData,
				...(liveData?.key === dataKey ? liveData.values : undefined),
			}
		: presentation?.audienceData
	const liveSlideId = presenting ? slide?.id : undefined
	useExternalInstanceSync(() => {
		onPresent?.(liveSlideId, liveSlideId ? currentFragment : undefined)
	}, [liveSlideId, currentFragment, onPresent])

	const queue = useRef(Promise.resolve())
	useResourceLifetime(() => {
		if (!live || !fileId || !liveSlideId) return () => {}
		let active = true
		const publishPosition = () => {
			queue.current = queue.current
				.then(async () => {
					if (!active) return
					await setWorkspacePresentationSession({
						data: {
							orgSlug,
							fileId,
							id: live.id,
							command: 'advance',
							position: {
								slideId: liveSlideId,
								fragment: currentFragment,
								media,
							},
						},
					})
				})
				.catch(() => {})
		}
		publishPosition()
		const timer = window.setInterval(publishPosition, 4000)
		return () => {
			active = false
			window.clearInterval(timer)
		}
	}, [orgSlug, fileId, live, liveSlideId, currentFragment, media])

	async function toggleLive() {
		if (!fileId || !sessionKey || !slide || startingLive) return
		setStartingLive(true)
		setError('')
		try {
			if (live) {
				await setWorkspacePresentationSession({
					data: { orgSlug, fileId, id: live.id, command: 'end' },
				})
				sessionStorage.removeItem(sessionKey)
				sessionStorage.removeItem(sessionKey + ':invite')
				setLive(undefined)
				setInvitationLink(undefined)
			} else {
				const id = crypto.randomUUID()
				const { content, session } = await setWorkspacePresentationSession({
					data: {
						orgSlug,
						fileId,
						id,
						command: 'start',
						position: { slideId: slide.id, fragment: currentFragment, media },
					},
				})
				if (content === undefined) throw new Error('Missing live revision')
				sessionStorage.setItem(sessionKey, id)
				setLive({ id, content, revisionId: session.revisionId })
			}
			setAudienceLink(undefined)
			setCopiedAt(undefined)
		} catch {
			setError(
				live
					? 'Could not end the live session.'
					: 'Could not start the live session.',
			)
		} finally {
			setStartingLive(false)
		}
	}
	if (!presentation || !slide)
		return <p>Presentation content is unavailable.</p>

	function select(offset: number) {
		if (followedSlideId) return
		const nextFragment = currentFragment + offset
		if (nextFragment >= 0 && nextFragment <= lastFragment) {
			setFragment(nextFragment, slide)
			return
		}
		const next = presentation?.slides[index + offset]
		if (!next) return
		setSlideId(next.id)
		setFragment(offset < 0 ? (next.fragments?.length ?? 1) - 1 : 0, next)
	}

	return (
		<div
			ref={stage}
			role="region"
			aria-label="Presentation"
			{...css({
				'--display': 'flex',
				'--flex-direction': 'column',
				'--height': showNotes ? '100%' : undefined,
				'--min-height': notesVisible
					? `${minNotesHeight + minSlideHeight + resizeHandleHeight + 36}px`
					: undefined,
				'--background': colors.background,
				'--color': colors.text,
				'--{&:fullscreen}_justify-content': notesVisible ? undefined : 'center',
				'--{&:fullscreen}_align-items': 'center',
				'--{&:fullscreen}_background': colors.background,
				'--{&:fullscreen_[data-slide-stage]}_width': notesVisible
					? '100%'
					: `min(100%, calc((100dvh - 80px) * ${stageRatio}))`,
				'--{&:fullscreen_[data-slide-controls]}_background': colors.surface,
				'--{&:fullscreen_[data-slide-controls]}_border-radius': '8px',
				'--{&:fullscreen_[data-slide-controls]}_margin-bottom': notesVisible
					? 0
					: spacing.sm,
				'--{&:fullscreen_[data-slide-controls]}_width': notesVisible
					? '100%'
					: undefined,
			})}
		>
			<div
				ref={toolbar}
				data-slide-controls=""
				role="toolbar"
				tabIndex={0}
				aria-label="Presentation controls"
				onKeyDown={(event) => {
					if (
						event.defaultPrevented ||
						event.altKey ||
						event.ctrlKey ||
						event.metaKey ||
						event.shiftKey
					)
						return
					if (event.key === 'ArrowLeft') select(-1)
					else if (event.key === 'ArrowRight') select(1)
					else return
					event.preventDefault()
				}}
				{...css({
					'--display': 'flex',
					'--align-items': 'center',
					'--justify-content': 'flex-start',
					'--gap': `calc(${spacing.xs} * 3 / 4)`,
					'--flex-shrink': 0,
					'--box-sizing': 'border-box',
					'--flex-wrap': 'wrap',
					'--padding': `${spacing.xs} calc(${spacing.xs} * 10 / 4)`,
					'--border-bottom': `1px solid ${colors.borderSubtle}`,
					'--background': colors.surface,
					'--font-size': typography.fontSize.sm,
				})}
			>
				{canShowRail && (
					<PresentationAction
						label="Slides"
						pressed={railOpen}
						onClick={() => setRailOpen(!railOpen)}
					>
						{renderIcon('view-list')}
					</PresentationAction>
				)}
				<PresentationAction
					label="Previous"
					onClick={() => select(-1)}
					disabled={
						Boolean(followedSlideId) || (index === 0 && currentFragment === 0)
					}
				>
					{renderIcon('chevron-left')}
				</PresentationAction>
				<span
					aria-live="polite"
					{...css({
						'--font-variant-numeric': 'tabular-nums',
						'--color': colors.textMuted,
						'--padding-inline': spacing.xs,
					})}
				>
					{index + 1} / {presentation.slides.length}
					{lastFragment > 0 &&
						` · ${currentFragment + 1} / ${lastFragment + 1}`}
				</span>
				<PresentationAction
					label="Next"
					onClick={() => select(1)}
					disabled={
						Boolean(followedSlideId) ||
						(index + 1 === presentation.slides.length &&
							currentFragment === lastFragment)
					}
				>
					{renderIcon('chevron-right')}
				</PresentationAction>
				{!live && !publicFollow?.enabled && (
					<PresentationAction
						label="Copy reveal link"
						onClick={() => {
							const url = new URL(location.href)
							url.hash = new URLSearchParams({
								slide: slide.id,
								reveal: presentationRevealIds(slide)[currentFragment]!,
							}).toString()
							void writeClipboardText(url.href).then(
								() => setRevealNotice('Reveal link copied.'),
								() => setRevealNotice('Could not copy the reveal link.'),
							)
						}}
					>
						{renderIcon('link')}
					</PresentationAction>
				)}
				{onComment && !live && !publicFollow?.enabled && (
					<PresentationAction
						label={
							commentRevealId === undefined
								? 'Comment on slide'
								: 'Comment on reveal'
						}
						onClick={() =>
							onComment({
								kind: 'presentation',
								slideId: slide.id,
								revealId: commentRevealId,
								title: slide.title,
							})
						}
					>
						{renderIcon('message')}
					</PresentationAction>
				)}
				{revealNotice && (
					<small role="status" {...css({ '--color': colors.textMuted })}>
						{revealNotice}
					</small>
				)}
				{publicFollow?.enabled && !publicFollow.slideId && (
					<span role="status">Waiting for presenter</span>
				)}
				<PresentationAction
					label={muted ? 'Unmute' : 'Mute'}
					pressed={muted}
					onClick={() => setMuted(!muted)}
				>
					<svg
						aria-hidden="true"
						width="16"
						height="16"
						viewBox="0 0 16 16"
						fill="none"
						stroke="currentColor"
						strokeWidth="1.4"
						strokeLinecap="round"
						strokeLinejoin="round"
					>
						<path d="M2 6h3l3-3v10l-3-3H2z" />
						{muted ? (
							<path d="m11 6 3 4m0-4-3 4" />
						) : (
							<path d="M11 6a3 3 0 0 1 0 4m2-6a6 6 0 0 1 0 8" />
						)}
					</svg>
				</PresentationAction>
				{onPresent && !presenter && (
					<Button
						variant="ghost"
						type="button"
						{...css(controlCss, {
							'--padding-inline': spacing.sm,
							'--gap': `calc(${spacing.xs} * 5 / 4)`,
						})}
						disabled={startingLive}
						onClick={() => void toggleLive()}
					>
						{renderIcon(presenting ? 'close' : 'announcement')}
						{presenting ? 'End live' : 'Go live'}
					</Button>
				)}
				{presenting && (
					<div
						role="group"
						aria-label="Audience links"
						{...css({
							'--display': 'flex',
							'--align-items': 'center',
							'--gap': '2px',
						})}
					>
						{audienceLink ? (
							<>
								<PresentationAction label="Audience view" href={audienceLink}>
									{renderIcon('arrow-up-right', { size: '16px' })}
								</PresentationAction>
								<PresentationAction
									label="Copy link"
									tooltip={copied ? 'Copied' : 'Copy link'}
									onClick={async () => {
										try {
											await writeClipboardText(audienceLink)
											setCopiedAt(performance.now())
										} catch {
											setError('Could not copy the audience link.')
										}
									}}
								>
									{renderIcon(copied ? 'check' : 'copy', { size: '16px' })}
								</PresentationAction>
								{copied && (
									<span
										role="status"
										{...css({
											'--position': 'absolute',
											'--width': '1px',
											'--height': '1px',
											'--overflow': 'hidden',
											'--clip-path': 'inset(50%)',
										})}
									>
										Audience link copied.
									</span>
								)}
							</>
						) : (
							onShare && (
								<PresentationAction label="Share" onClick={onShare}>
									{renderIcon('share', { size: '16px' })}
								</PresentationAction>
							)
						)}
						{live && onShare && (
							<PresentationAction
								label={
									invitationLink
										? 'Revoke session invite'
										: 'Create session invite'
								}
								disabled={updatingInvitation}
								onClick={() => void toggleInvitation()}
							>
								{renderIcon(invitationLink ? 'link-break' : 'users', {
									size: '16px',
								})}
							</PresentationAction>
						)}
						{live && invitationLink && (
							<>
								<PresentationAction
									label="Open invitation"
									href={invitationLink}
								>
									{renderIcon('eye', { size: '16px' })}
								</PresentationAction>
								<PresentationAction
									label="Copy invitation"
									tooltip={
										invitationCopied ? 'Invitation copied' : 'Copy invitation'
									}
									showTooltip={invitationCopied}
									onClick={() => {
										void writeClipboardText(invitationLink).then(
											() => setCopiedInvitation({ link: invitationLink }),
											() => setError('Could not copy the invitation.'),
										)
									}}
								>
									{renderIcon('clipboard', { size: '16px' })}
								</PresentationAction>
							</>
						)}
					</div>
				)}
				{!presenting &&
					(presenter ? [presenter] : presenters).map((person) => (
						<Button
							variant="ghost"
							type="button"
							{...css(controlCss)}
							key={person.sessionId}
							onClick={() => {
								setFollowing(presenter ? undefined : person.sessionId)
							}}
						>
							{presenter ? 'Stop following' : 'Follow ' + person.actor.name}
						</Button>
					))}
				{showNotes && composition && !live && !publicFollow?.enabled && (
					<PresentationAction
						label="Print presentation"
						onClick={() =>
							setPrintDeck({
								deck: presentation,
								timeline: hyperframes ? timelineContent : undefined,
								data: deckData,
							})
						}
					>
						{renderIcon('print')}
					</PresentationAction>
				)}
				{canDownloadPowerPoint && (
					<PresentationAction
						label="Download PowerPoint"
						disabled={exporting}
						onClick={async () => {
							setExporting(true)
							setError('')
							try {
								if (import.meta.env.SSR) {
									throw new Error(
										'PowerPoint export is only available in the browser.',
									)
								}
								const { exportPresentationPowerPoint } =
									await import('./presentation-powerpoint-export.ts')
								const source = dataFileId
								let revision: Promise<string> | undefined
								const captureFrame = source
									? async (slideId: string) => {
											revision ??= readFileRevision({
												data: {
													orgSlug,
													fileId: source,
													revisionId: dataRevisionId,
												},
											}).then(({ file }) => {
												const id =
													dataRevisionId ?? file.headVersion ?? file.revisionId
												if (
													!id ||
													JSON.stringify(
														readWorkspacePresentation(file.content),
													) !== JSON.stringify(presentation)
												)
													throw new Error(
														'The presentation changed. Try exporting again after it saves.',
													)
												return id
											})
											return captureWorkspacePresentationFrame({
												data: {
													orgSlug,
													fileId: source,
													revisionId: await revision,
													slideId,
												},
											})
										}
									: undefined
								downloadBlob(
									await exportPresentationPowerPoint(
										presentation,
										name,
										timelineContent,
										captureFrame,
									),
									name + '.pptx',
								)
							} catch (error) {
								setError(
									error instanceof Error
										? error.message
										: 'Could not download the PowerPoint file.',
								)
							} finally {
								setExporting(false)
							}
						}}
					>
						{renderIcon('file')}
					</PresentationAction>
				)}

				<PresentationAction
					label="Fullscreen"
					alignEnd
					onClick={async () => {
						try {
							if (document.fullscreenElement === stage.current)
								await document.exitFullscreen()
							else await stage.current?.requestFullscreen()
							setError('')
						} catch {
							setError('Fullscreen is unavailable.')
						}
					}}
				>
					<svg
						aria-hidden="true"
						width="16"
						height="16"
						viewBox="0 0 16 16"
						fill="none"
						stroke="currentColor"
						strokeWidth="1.5"
					>
						<path d="M2.75 6V2.75H6m4 0h3.25V6m0 4v3.25H10m-4 0H2.75V10" />
					</svg>
				</PresentationAction>
			</div>
			{showNotes && presentation.importDiagnostics?.length ? (
				<details
					{...css({
						'--padding': `calc(${spacing.xs} * 6 / 4) calc(${spacing.xs} * 12 / 4)`,
						'--max-height': '120px',
						'--overflow': 'auto',
						'--flex-shrink': 0,
					})}
				>
					<summary>
						Import issues ({presentation.importDiagnostics.length})
					</summary>
					<ul>
						{presentation.importDiagnostics.map((issue) => (
							<li key={issue.code + issue.message}>{issue.message}</li>
						))}
					</ul>
				</details>
			) : null}
			<div
				data-slide-stage=""
				{...css({
					'--display': 'flex',
					'--background': colors.background,
					'--width': '100%',
					'--aspect-ratio':
						notesVisible && requestedNotesHeight !== undefined
							? undefined
							: stageRatio,
					'--flex': notesVisible
						? requestedNotesHeight === undefined
							? '0 1 auto'
							: '1 1 0'
						: undefined,
					'--min-height': notesVisible ? `${minSlideHeight}px` : undefined,
					'--max-height': 'calc(100dvh - 64px)',
				})}
			>
				{showRail && (
					<PresentationSlideRail
						slides={presentation.slides}
						index={index}
						aspectRatio={stageRatio}
						renderThumbnail={
							timelineUrl && timelineContent === undefined
								? undefined
								: (item) => {
										const preview = hyperframes
											? composition
											: timelineContent === undefined
												? nativePresentationComposition({
														...presentation,
														slides: [item],
													})
												: undefined
										return preview ? (
											<HyperframesPlayback
												key={JSON.stringify([
													timelineUrl,
													preview,
													item.sceneId,
													item.fragments,
													item.time,
												])}
												orgSlug={orgSlug}
												content={preview}
												slides={hyperframes ? [item] : undefined}
												initial={{
													index: 0,
													fragment: 0,
													slideId: item.id,
													revealId: presentationRevealIds(item)[0]!,
													locked: true,
												}}
												data={deckData}
												onPosition={() => {}}
												muted
												thumbnail
											/>
										) : (
											<HtmlPreview
												orgSlug={orgSlug}
												title="Slide thumbnail"
												inline={false}
												content={timelineContent ?? item.html}
												viewport={viewport}
												backdrop={colors.background}
												timelineTime={item.fragments?.[0] ?? item.time ?? 0}
												fill
											/>
										)
									}
						}
						imported={Boolean(
							presentation.timelineFile || presentation.timelineHtml,
						)}
						onSelect={(id) => {
							setSlideId(id)
							setFragment(
								0,
								presentation.slides.find((item) => item.id === id),
							)
						}}
						onEdit={
							onSlideEdit &&
							((operation) => {
								try {
									onSlideEdit(operation)
									if (
										operation.kind === 'update' &&
										slide?.id === operation.id &&
										operation.changes.revealIds
									) {
										setFragment(currentFragment, slide)
									}
									setError('')
									return true
								} catch (error) {
									setError(
										error instanceof Error
											? error.message
											: 'Could not update slides.',
									)
									return false
								}
							})
						}
					/>
				)}
				<div
					{...css({
						'--display': 'flex',
						'--flex': '1 1 0',
						'--min-width': '0',
					})}
				>
					{composition ? (
						<HyperframesPlayback
							key={JSON.stringify([
								timelineUrl ??
									(hyperframes
										? timelineContent
										: presentation.slides.map(({ id, html, fragments }) => [
												id,
												html,
												fragments,
											])),
								hyperframes &&
									presentation.slides.map(
										({ id, sceneId, title, fragments, time }) => [
											id,
											sceneId ?? title,
											fragments,
											time,
										],
									),
							])}
							slides={hyperframes ? presentation.slides : undefined}
							data={deckData}
							orgSlug={orgSlug}
							content={composition}
							initial={{
								index,
								fragment: currentFragment,
								slideId: slide.id,
								revealId: presentationRevealIds(slide)[currentFragment]!,
								locked: Boolean(followedSlideId || publicFollow?.enabled),
							}}
							onPosition={(slideIndex, revealIndex) => {
								if (followedSlideId || publicFollow?.enabled) return
								const target = presentation.slides[slideIndex]
								if (
									!target ||
									revealIndex < 0 ||
									revealIndex >= (target.fragments?.length ?? 1)
								)
									return
								setSlideId(target.id)
								setFragment(revealIndex, target)
							}}
							muted={muted}
							onMedia={live ? setMedia : undefined}
							remoteMedia={publicFollow?.media}
							mediaElapsedMs={publicFollow?.mediaElapsedMs}
						/>
					) : timelineUrl && timelineContent === undefined ? (
						<p role="status">
							{asset?.url === timelineUrl
								? 'Presentation timeline unavailable.'
								: 'Loading presentation timeline'}
						</p>
					) : (
						<HtmlPreview
							key={timelineContent === undefined ? slide.id : 'timeline'}
							orgSlug={orgSlug}
							title={name + ' · ' + slide.title}
							content={timelineContent ?? slide.html}
							backdrop={colors.background}
							viewport={viewport}
							timelineTime={
								timelineContent === undefined
									? undefined
									: (slide.fragments?.[currentFragment] ?? slide.time ?? 0)
							}
							inline={false}
							fill
						/>
					)}
				</div>
			</div>
			{notesVisible && (
				<div
					role="separator"
					tabIndex={0}
					aria-label="Resize speaker notes"
					aria-orientation="horizontal"
					aria-controls={notesId}
					aria-valuemin={minNotesHeight}
					aria-valuemax={notesSize.max}
					aria-valuenow={Math.min(notesSize.height, notesSize.max)}
					title="Drag to resize speaker notes. Double-click to reset."
					onDoubleClick={() => setRequestedNotesHeight(undefined)}
					onPointerDown={(event) => {
						if (event.button !== 0 || !notesPane.current) return
						event.preventDefault()
						event.currentTarget.focus({ preventScroll: true })
						event.currentTarget.setPointerCapture(event.pointerId)
						drag.current = {
							pointer: event.pointerId,
							y: event.clientY,
							height: notesPane.current.offsetHeight,
						}
					}}
					onPointerMove={(event) => {
						const active = drag.current
						if (active?.pointer === event.pointerId)
							resizeNotes(active.height + active.y - event.clientY)
					}}
					onLostPointerCapture={() => {
						drag.current = undefined
					}}
					onKeyDown={(event) => {
						const height = notesPane.current?.offsetHeight ?? minNotesHeight
						if (event.key === 'ArrowUp') resizeNotes(height + 24)
						else if (event.key === 'ArrowDown') resizeNotes(height - 24)
						else if (event.key === 'Home') resizeNotes(minNotesHeight)
						else if (event.key === 'End') resizeNotes(notesSize.max)
						else return
						event.preventDefault()
					}}
					{...css({
						'--display': 'grid',
						'--place-items': 'center',
						'--width': '100%',
						'--flex': `0 0 ${resizeHandleHeight}px`,
						'--cursor': 'row-resize',
						'--touch-action': 'none',
						'--user-select': 'none',
						'--background': colors.surface,
						'--after_content': '""',
						'--after_width': '26px',
						'--after_height': '3px',
						'--after_border-radius': '3px',
						'--after_background': colors.border,
						'--{&:hover::after,&:focus-visible::after}_background':
							colors.primary,
					})}
				/>
			)}
			{showNotes && (
				<div
					id={notesId}
					ref={notesPane}
					hidden={!notesVisible}
					{...css({
						'--width': '100%',
						'--min-height': `${minNotesHeight}px`,
						'--flex':
							requestedNotesHeight === undefined
								? `1 0 ${minNotesHeight}px`
								: `0 0 ${Math.min(requestedNotesHeight, notesSize.max)}px`,
					})}
				>
					<PresentationSpeakerNotes
						slides={presentation.slides}
						index={index}
						fragment={currentFragment}
						onNoteChange={live ? undefined : onNoteChange}
					/>
				</div>
			)}
			{printDeck && (
				<Suspense fallback={<p role="status">Preparing print preview</p>}>
					<PresentationPrintDialog
						name={name}
						{...printDeck}
						orgSlug={orgSlug}
						onClose={() => setPrintDeck(undefined)}
					/>
				</Suspense>
			)}
			{error && <p role="status">{error}</p>}
		</div>
	)
}
