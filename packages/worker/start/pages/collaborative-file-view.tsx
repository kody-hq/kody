/** @jsxImportSource @emotion/react */
import { stackCss } from '../components/layout.tsx'
import { appHotkeys } from '../commands/hotkeys.ts'
import {
	useCallback,
	useEffectEvent,
	useMemo,
	type RefObject,
	useRef,
	useState,
	useSyncExternalStore,
	type ReactNode,
} from 'react'
import {
	useExternalInstanceSync,
	useLayoutMeasure,
	useResourceLifetime,
} from '../lib/primitives.ts'
import { useNow } from '../lib/use-now.ts'
import { FileAnchorContext } from './file-anchor-context.ts'
import * as Y from 'yjs'
import { ContextMenuSurface } from '../components/context-menu-surface.tsx'
import { Popover } from '@base-ui/react/popover'
import { renderIcon } from '../components/icon.tsx'
import { filePresenceMark } from '#universal/file-presence-client.ts'
import { Button } from '../components/button.tsx'
import { getButtonCss } from '#universal/styles/style-primitives.ts'
import {
	overlayPopupCss,
	overlayPositionerCss,
} from '../components/overlay-styles.ts'
import { createPortal } from 'react-dom'
import { useHotkey } from '@tanstack/react-hotkeys'
import { FileComments, CommentIcon } from './file-comments.tsx'
import { DbProvider, useLiveQuery } from '@tanstack/react-db'
import { CollaborativeTextEditor } from './collaborative-text-editor.tsx'
import { FileRoomClient } from './file-room-client.ts'
import { actorColor } from '#universal/collaboration-color.ts'
import { WorkspacePageEditor } from './lazy-workspace-page-editor.tsx'
import { WorkspacePresentationView } from './workspace-presentation-view.tsx'
import { workspacePresentationMediaType } from '#universal/workspace-presentation.ts'
import { WorkspaceWorkbookGrid } from './lazy-workspace-workbook-grid.tsx'
import {
	appendWorkbookLines,
	insertWorkbookLines,
	deleteWorkbookLines,
	deleteWorkbookSheet,
	type WorkspaceWorkbook,
	type WorkbookDeleteLines,
	readWorkspaceWorkbook,
	workspaceWorkbookMediaType,
} from '#universal/workspace-workbook.ts'
import { saveFile } from '#start/server/files'
import {
	collaborativeContent,
	updateCollaborativeWorkbookCells,
	importCollaborativeWorkbookData,
	pasteCollaborativeWorkbookCells,
	moveCollaborativeWorkbookRange,
	updateCollaborativeWorkbookCellBatches,
	createWorkbookUndoManager,
	updateCollaborativePresentationNote,
	patchCollaborativePresentationSlide,
	addCollaborativeWorkbookSheets,
	renameCollaborativeWorkbookSheet,
	moveCollaborativeWorkbookSheet,
	setCollaborativeWorkbookSheetHidden,
	setCollaborativeWorkbookGridlines,
	setCollaborativeWorkbookSheetTabColor,
	resizeCollaborativeWorkbookColumn,
	resizeCollaborativeWorkbookRow,
	addCollaborativeWorkbookNamedRange,
	changeCollaborativeWorkbookNamedRange,
	appendCollaborativeWorkbookLine,
	setCollaborativeWorkbookFreeze,
	setCollaborativeWorkbookChart,
	setCollaborativeWorkbookPivot,
	setCollaborativeWorkbookFilterView,
	setCollaborativeWorkbookLineVisibility,
	setCollaborativeWorkbookLineGroup,
	setCollaborativeWorkbookMerges,
	setWorkbookConditionalFormat,
	pasteCollaborativeWorkbookConditionalFormats,
	setWorkbookDropdown,
	pasteCollaborativeWorkbookDropdowns,
} from '#universal/collaborative-document.ts'
import {
	workspacePageMediaType,
	type RenderPageFile,
} from '#universal/workspace-page.ts'
import {
	participantOpacity,
	type CommentAnchor,
	type FileThread,
	type CommentCommand,
} from '#universal/file-collaboration.ts'
import type { FileMetadata } from '#universal/files.ts'
import { colors, mq, typography, spacing } from '#universal/styles/tokens.ts'
import { LoadingIndicator } from '../components/loading-indicator.tsx'
import { fileAssetUrl } from '#universal/file-assets.ts'
import { fileViewerKind } from '#universal/file-viewers.ts'
import { VideoCommentPlayer } from './file-viewers/video-comment-player.tsx'
import { workspaceProse } from './workspace-prose.ts'
import { FileStorageSettings } from './lazy-file-storage-settings.tsx'

const commentsSlideMs = 220
const pageColumn = { maxWidth: workspaceProse.width, marginInline: 'auto' }
const avatarSize = 26
const desktopAvatarLimit = 4
const mobileAvatarLimit = 1

/** Open discussions loaded so far, with a "+" while older pages are unread. */
function openThreadCount(
	threads: Array<{ resolvedAt: string | null }>,
	more: boolean,
) {
	const count = threads.filter((thread) => !thread.resolvedAt).length
	return count ? `${count}${more ? '+' : ''}` : null
}
function presenceOverflowLabel(count: number, visible: number) {
	return count > visible ? `+${count - visible}` : '⋯'
}

const avatarButtonCss = {
	position: 'relative',
	display: 'inline-flex',
	padding: 0,
	border: 0,
	borderRadius: '50%',
	background: 'transparent',
	cursor: 'pointer',
	'&:focus-visible': {
		outline: `2px solid ${colors.primary}`,
		outlineOffset: 2,
	},
} as const
const ghostXsCss = getButtonCss({ variant: 'ghost', size: 'xs' })
const time = (value: number) => {
	const minutes = Math.max(0, Math.floor((Date.now() - value) / 60000))
	return minutes < 1
		? 'Just now'
		: minutes < 60
			? `${minutes} min ago`
			: minutes < 1440
				? `${Math.floor(minutes / 60)} hr ago`
				: `${Math.floor(minutes / 1440)} days ago`
}
export default function CollaborativeFileView(props: {
	orgSlug: string
	fileId: string
	workbookFilterView?: string
	workbookRange?: string
	workbookSheet?: string
	name: string
	personId: string
	mediaType: string
	/** An uploaded binary: this view shows it and never edits its bytes. */
	binary?: boolean
	revisionId: string
	onVersionChange?: () => void
	onSharePresentation?: () => void
	sheetCopyDestinations?: Array<{ id: string; label: string }>
	onCopySheetToExistingWorkbook?: (
		destination: string,
		content: WorkspaceWorkbook,
	) => Promise<void>
	onCopyWorkbookSheet?: (
		name: string,
		content: WorkspaceWorkbook,
	) => Promise<boolean>
	canManageStorage?: boolean
	content: string
	files: Array<FileMetadata>
	linkFiles?: Array<FileMetadata>
	renderFile: RenderPageFile<ReactNode>
	renderPreviewFile: RenderPageFile<ReactNode>
	loadLinkTitle?: (url: string) => Promise<string | null>
	toolbarRef: RefObject<HTMLElement | null>
	title?: ReactNode
	children?: ReactNode
	pageChildren?: ReactNode
	renderPreview?: (content: string) => ReactNode
	/** The text editor or preview takes the height of the pane and scrolls inside it. */
	fillPane?: boolean
}) {
	const client = useFileRoom(props.orgSlug, props.fileId, props.personId)
	if (!client) return <LoadingIndicator label="Connecting to file" />
	return (
		<DbProvider client={client.db}>
			<CollaborationView {...props} client={client} />
		</DbProvider>
	)
}
// Age the presence labels without re-rendering the open editor on a timer.
function PresenceClock({ children }: { children: () => ReactNode }) {
	useNow(5_000)
	return children()
}

function CollaborationView({
	client,
	...props
}: Parameters<typeof CollaborativeFileView>[0] & { client: FileRoomClient }) {
	const [toolbarHost, setToolbarHost] = useState<HTMLElement | null>(null)
	useLayoutMeasure(() => {
		setToolbarHost(props.toolbarRef.current)
	}, [props.toolbarRef])
	const state = useSyncExternalStore(
		client.subscribe,
		client.getSnapshot,
		client.getSnapshot,
	)
	async function insertWorkbookLinesOnline(
		sheetId: string,
		axis: 'rows' | 'columns',
		count: number,
		beforeId?: string,
	) {
		const rewrite =
			beforeId && !import.meta.env.SSR
				? await import('#universal/workbook-sheet-references.ts').then(
						({ loadWorkbookLineInsertionRewriter }) =>
							loadWorkbookLineInsertionRewriter(),
					)
				: undefined
		await saveWorkbookStructure((workbook) => {
			const change = {
				sheet_id: sheetId,
				axis,
				ids: Array.from({ length: count }, () => crypto.randomUUID()),
			}
			if (beforeId && rewrite)
				insertWorkbookLines(
					workbook,
					{ ...change, before_id: beforeId },
					rewrite,
				)
			else appendWorkbookLines(workbook, change)
		})
	}

	async function deleteWorkbookLinesOnline(change: WorkbookDeleteLines) {
		if (import.meta.env.SSR) {
			throw new Error('Workbook edits require the browser.')
		}
		const { loadWorkbookLineReferenceRewriter } =
			await import('#universal/workbook-sheet-references.ts')
		const rewrite = await loadWorkbookLineReferenceRewriter()
		await saveWorkbookStructure((workbook) =>
			deleteWorkbookLines(workbook, change, rewrite),
		)
	}

	async function deleteWorkbookSheetOnline(sheetId: string) {
		if (import.meta.env.SSR) {
			throw new Error('Workbook edits require the browser.')
		}
		const { loadWorkbookSheetReferenceRewriter } =
			await import('#universal/workbook-sheet-references.ts')
		const rewrite = await loadWorkbookSheetReferenceRewriter()
		await saveWorkbookStructure((workbook) =>
			deleteWorkbookSheet(workbook, sheetId, rewrite),
		)
	}

	async function saveWorkbookStructure(
		edit: (workbook: WorkspaceWorkbook) => void,
	) {
		const current = client.getSnapshot()
		if (current.status !== 'saved' || !current.snapshot)
			throw new Error('Wait for the workbook to finish saving and try again.')
		const workbook = readWorkspaceWorkbook(
			collaborativeContent(client.doc, props.mediaType),
		)
		edit(workbook)
		const writeId = crypto.randomUUID()
		const cancelTracking = client.trackWorkbookRevision(writeId)
		try {
			const result = await saveFile({
				data: {
					orgSlug: props.orgSlug,
					input: {
						file_id: props.fileId,
						write_id: writeId,
						base_revision_id: current.snapshot.revisionId,
						content: JSON.stringify(workbook),
					},
				},
			})
			if (!result.ok)
				throw new Error(
					result.code === 'revision_conflict'
						? 'The workbook changed. Try the edit again.'
						: result.message,
				)
		} catch (error) {
			cancelTracking()
			throw error
		}
	}

	const refreshedVersion = useRef(props.revisionId)
	const snapshotRevisionId = state.snapshot?.revisionId
	const { revisionId: propsRevisionId, onVersionChange } = props
	useExternalInstanceSync(() => {
		if (
			snapshotRevisionId &&
			snapshotRevisionId !== propsRevisionId &&
			snapshotRevisionId !== refreshedVersion.current &&
			onVersionChange
		) {
			refreshedVersion.current = snapshotRevisionId
			onVersionChange()
		}
	}, [snapshotRevisionId, propsRevisionId, onVersionChange])
	const { data: threads = [] } = useLiveQuery({
		query: (q) => q.from({ thread: client.threads.options }),
	})
	const { data: comments = [] } = useLiveQuery({
		query: (q) => q.from({ comment: client.comments.options }),
	})
	const { data: participants = [] } = useLiveQuery({
		query: (q) => q.from({ participant: client.participants.options }),
	})
	const { data: recent = [] } = useLiveQuery({
		query: (q) => q.from({ recent: client.recent.options }),
	})
	const [content, setContent] = useState(props.content),
		[open, setOpen] = useState(false),
		[closingComments, setClosingComments] = useState(false),
		[storageOpen, setStorageOpen] = useState(false),
		[people, setPeople] = useState(false),
		[active, setActive] = useState<string | null>(null),
		[anchor, setAnchor] = useState<CommentAnchor>({ kind: 'file' }),
		[composing, setComposing] = useState(false),
		[error, setError] = useState('')
	const video = useRef<HTMLMediaElement>(null)
	const documentRoot = useRef<HTMLDivElement>(null)
	const returnFocus = useRef<HTMLElement | null>(null)
	const closingTimer = useRef<number | undefined>(undefined)
	function closeComments() {
		const animate = !window.matchMedia('(prefers-reduced-motion: reduce)')
			.matches
		setClosingComments(animate)
		window.clearTimeout(closingTimer.current)
		if (animate)
			closingTimer.current = window.setTimeout(
				() => setClosingComments(false),
				commentsSlideMs,
			)
		setOpen(false)
		setComposing(false)
		setActive(null)
		requestAnimationFrame(() => {
			const target = returnFocus.current?.isConnected
				? returnFocus.current
				: documentRoot.current?.querySelector<HTMLElement>(
						'[aria-label="Page content"], [aria-label="Document text"]',
					)
			target?.focus({ preventScroll: true })
		})
	}
	useHotkey(
		appHotkeys['comments.close'],
		(event) => {
			if (
				event.target instanceof Element &&
				event.target.closest(
					'[role=menu], [role=listbox], [role=combobox][aria-expanded=true], [popover]:popover-open',
				)
			)
				return
			event.preventDefault()
			event.stopPropagation()
			closeComments()
		},
		{
			target: documentRoot,
			enabled: open,
			ignoreInputs: false,
			ignoreDefaultPrevented: true,
			preventDefault: false,
		},
	)
	useHotkey(
		appHotkeys['comments.close'],
		(event) => {
			if (
				event.target instanceof Element &&
				event.target.closest(
					'[role=menu], [role=listbox], [role=combobox][aria-expanded=true], [popover]:popover-open',
				)
			)
				return
			event.preventDefault()
			event.stopPropagation()
			closeComments()
		},
		{
			target: toolbarHost,
			enabled: open,
			ignoreInputs: false,
			ignoreDefaultPrevented: true,
			preventDefault: false,
		},
	)
	useResourceLifetime(() => {
		let timer: number | undefined
		const update = () => {
			timer = undefined
			try {
				setContent(collaborativeContent(client.doc, props.mediaType))
			} catch {}
		}
		// A shared Page renders from Yjs; its serialized copy only feeds outlines
		// and menus, so it is refreshed off the typing path.
		const deferred = props.mediaType === workspacePageMediaType
		const changed = () => {
			if (!deferred) update()
			else timer ??= window.setTimeout(update, pageContentRefreshMs)
		}
		client.doc.on('update', changed)
		update()
		return () => {
			client.doc.off('update', changed)
			window.clearTimeout(timer)
		}
	}, [client, props.mediaType])
	const [workbookHistory, setWorkbookHistory] = useState<{
		manager: Y.UndoManager
		canUndo: boolean
		canRedo: boolean
	}>()
	function runWorkbookHistory(manager: Y.UndoManager, action: 'undo' | 'redo') {
		manager[action]()
		setWorkbookHistory({
			manager,
			canUndo: manager.canUndo(),
			canRedo: manager.canRedo(),
		})
	}

	useResourceLifetime(() => {
		if (props.mediaType !== workspaceWorkbookMediaType) return () => {}
		const manager = createWorkbookUndoManager(client.doc)
		const update = () =>
			setWorkbookHistory({
				manager,
				canUndo: manager.canUndo(),
				canRedo: manager.canRedo(),
			})
		manager.on('stack-item-added', update)
		manager.on('stack-item-popped', update)
		manager.on('stack-cleared', update)
		update()
		return () => manager.destroy()
	}, [client, props.mediaType])

	const access = state.snapshot?.access
	const live = new Map(
		[...participants]
			.filter((person) => person.sessionId !== client.sessionId)
			.sort(
				(a, b) =>
					Number(!!a.selection || !!a.blockId) -
						Number(!!b.selection || !!b.blockId) || a.lastSeen - b.lastSeen,
			)
			.map((p) => [p.actor.id, p]),
	)
	function participantCanJump(id: string) {
		const person = live.get(id)
		return (
			(props.mediaType === workspacePageMediaType ||
				(!props.renderPreview && !props.children)) &&
			!!(person?.selection || person?.blockId)
		)
	}
	function jumpToParticipant(id: string) {
		const person = live.get(id)
		const root = documentRoot.current
		if (!person || !root) return false
		const caret = root.querySelector<HTMLElement>(
			`[data-presence-session="${CSS.escape(person.sessionId)}"]`,
		)
		const block =
			person.blockId &&
			root.querySelector<HTMLElement>(
				`[data-page-block-id="${CSS.escape(person.blockId)}"]`,
			)
		const target = caret ?? block
		if (!target) return false
		const behavior = matchMedia('(prefers-reduced-motion: reduce)').matches
			? 'instant'
			: 'smooth'
		const textInput = caret
			?.closest('pre')
			?.parentElement?.querySelector('textarea')
		if (textInput) {
			const bounds = textInput.getBoundingClientRect()
			textInput.scrollTo({
				top:
					textInput.scrollTop +
					target.getBoundingClientRect().top -
					bounds.top -
					bounds.height / 2,
				behavior,
			})
			textInput.scrollIntoView({ block: 'nearest', behavior })
		} else {
			target.scrollIntoView({ block: 'center', inline: 'nearest', behavior })
		}
		return true
	}
	const isActive = (id: string) =>
		live.has(id) ||
		recent.some(
			(person) => person.id === id && (person.activeUntil ?? 0) > Date.now(),
		)
	const actors = [
		...new Map(
			[
				...recent,
				...participants.map((p) => ({
					id: p.actor.id,
					actor: p.actor,
					lastSeen: p.lastSeen,
					lastAction:
						p.state === 'editing' ? ('edited' as const) : ('viewed' as const),
				})),
			].map((p) => [p.id, p]),
		).values(),
	].filter((p) => p.id !== state.snapshot?.actor.id)
	async function command(value: CommentCommand) {
		try {
			setError('')
			await client.comment(value)
			return true
		} catch (e) {
			setError(
				e instanceof Error ? e.message : 'Could not update the discussion.',
			)
			return false
		}
	}
	const unreadActive =
		state.snapshot?.notifications
			.filter(
				(notification) =>
					active && notification.threadId === active && !notification.read,
			)
			.map((notification) => notification.id)
			.sort()
			.join(',') ?? ''
	const lastRead = useRef('')
	useResourceLifetime(() => {
		if (!open || !active || !unreadActive) return () => {}
		const read = () => {
			if (!document.hasFocus() || document.visibilityState !== 'visible') return
			const key = `${active}:${unreadActive}`
			if (lastRead.current === key) return
			lastRead.current = key
			void client
				.comment({
					kind: 'read',
					operationId: crypto.randomUUID(),
					threadId: active,
					sequence: client.getSnapshot().snapshot?.sequence ?? 0,
				})
				.catch(() => {
					lastRead.current = ''
				})
		}
		read()
		window.addEventListener('focus', read)
		document.addEventListener('visibilitychange', read)
		return () => {
			window.removeEventListener('focus', read)
			document.removeEventListener('visibilitychange', read)
		}
	}, [client, open, active, unreadActive])
	const viewerKind = fileViewerKind(props.name, props.mediaType)
	const isVideo = viewerKind === 'video'
	const isAudio = viewerKind === 'audio'
	const isImage = viewerKind === 'image'
	const isPresentation = props.mediaType === workspacePresentationMediaType
	const isWorkbook = props.mediaType === workspaceWorkbookMediaType
	const fillDocument = isPresentation || isWorkbook
	const videoThreads = threads.filter(
		(thread) =>
			thread.anchor.kind === viewerKind &&
			thread.revisionId === props.revisionId &&
			!thread.outdated,
	)
	const revisionId = state.snapshot?.revisionId ?? props.revisionId
	// Each save changes the revision; only revision-bound anchors depend on it.
	const anchorRevisionId = threads.some(({ anchor }) =>
		revisionBoundAnchorKinds.has(anchor.kind),
	)
		? revisionId
		: null
	const commentThreads = useMemo(
		() =>
			threads.map((thread) => {
				const location = thread.anchor
				const anchorRevision =
					location.kind === 'video'
						? thread.revisionId
						: location.kind === 'audio' ||
							  location.kind === 'image' ||
							  location.kind === 'json' ||
							  location.kind === 'csv'
							? location.revisionId
							: undefined
				return anchorRevision && anchorRevision !== anchorRevisionId
					? { ...thread, outdated: true }
					: thread
			}),
		[threads, anchorRevisionId],
	)
	function contextCommentAnchor(target: Element): CommentAnchor {
		const fileAnchor = { kind: 'file' } as const
		const snapshot = client.getSnapshot().snapshot
		if (!snapshot || props.mediaType === workspacePageMediaType)
			return fileAnchor

		const workbookCell = target.closest<HTMLElement>('[data-workbook-cell]')
		if (isWorkbook && workbookCell) {
			const {
				workbookSheet,
				workbookRow,
				workbookColumn,
				workbookCell: address,
			} = workbookCell.dataset
			if (workbookSheet && workbookRow && workbookColumn)
				return {
					kind: 'workbook-cell',
					sheetId: workbookSheet,
					rowId: workbookRow,
					columnId: workbookColumn,
					address,
				}
		}
		const jsonRow = target.closest<HTMLElement>('[data-json-path]')
		if (viewerKind === 'json' && jsonRow)
			return { kind: 'json', pointer: jsonRow.dataset.jsonPath!, revisionId }
		const cell = target.closest<HTMLElement>('[data-csv-row][data-csv-column]')
		if (cell)
			return {
				kind: 'csv',
				row: Number(cell.dataset.csvRow),
				column: Number(cell.dataset.csvColumn),
				revisionId,
			}
		const text = client.doc.getText('content')
		const source = text.toString()
		let from: number
		let to: number
		if (
			target instanceof HTMLTextAreaElement &&
			target.getAttribute('aria-label') === 'Document text'
		) {
			from = target.selectionStart
			to = target.selectionEnd
		} else {
			const selection = window.getSelection()
			if (
				!selection ||
				selection.isCollapsed ||
				!selection.anchorNode ||
				!selection.focusNode ||
				!documentRoot.current?.contains(selection.anchorNode) ||
				!documentRoot.current.contains(selection.focusNode)
			)
				return fileAnchor
			const quote = selection.toString()
			from = source.indexOf(quote)
			if (!quote || from < 0 || source.indexOf(quote, from + 1) >= 0)
				return fileAnchor
			to = from + quote.length
		}
		const quote = source.slice(from, to).slice(0, 2000)
		if (!quote) return fileAnchor
		return {
			kind: 'text',
			start: JSON.stringify(Y.createRelativePositionFromTypeIndex(text, from)),
			end: JSON.stringify(Y.createRelativePositionFromTypeIndex(text, to)),
			quote,
			revisionId: snapshot.revisionId,
		}
	}

	function startComment(value: CommentAnchor) {
		returnFocus.current =
			value.kind === 'workbook-cell'
				? (documentRoot.current?.querySelector<HTMLInputElement>(
						`[data-workbook-sheet="${CSS.escape(value.sheetId)}"][data-workbook-row="${CSS.escape(value.rowId)}"][data-workbook-column="${CSS.escape(value.columnId)}"] input`,
					) ?? null)
				: ((value.kind === 'video' &&
					document.activeElement instanceof HTMLElement
						? document.activeElement
						: documentRoot.current?.querySelector<HTMLElement>(
								'[aria-label="Page content"], [aria-label="Document text"]',
							)) ?? null)
		setComposing(true)
		setError('')
		setAnchor(value)
		setActive(null)
		setOpen(true)
	}
	const [presentationJump, setPresentationJump] = useState<{
		anchor: Extract<CommentAnchor, { kind: 'presentation' }>
	}>()

	function selectThread(thread: FileThread) {
		setComposing(false)
		void command({
			kind: 'read',
			operationId: crypto.randomUUID(),
			threadId: thread.id,
			sequence: state.snapshot?.sequence ?? 0,
		})
		setActive(thread.id)
		setAnchor(thread.anchor)
		setOpen(true)
		if (thread.anchor.kind === 'video' || thread.anchor.kind === 'audio') {
			const element = video.current
			const seconds = thread.anchor.timeMs / 1000
			if (
				element &&
				!thread.outdated &&
				thread.revisionId === props.revisionId &&
				seconds <= element.duration
			) {
				element.pause()
				element.currentTime = seconds
			}
		} else if (thread.anchor.kind === 'presentation') {
			if (!thread.outdated) setPresentationJump({ anchor: thread.anchor })
		} else if (
			thread.anchor.kind === 'block' ||
			thread.anchor.kind === 'text'
		) {
			const id = thread.anchor.blockId
			if (id)
				documentRoot.current
					?.querySelector(`[data-page-block-id="${id}"]`)
					?.scrollIntoView({ block: 'center', behavior: 'smooth' })
		}
	}
	const onSelectThread = useLatestCallback(selectThread)
	const onStartComment = useLatestCallback(startComment)
	const canComment = !!access?.comment
	const activeAnchorId = open ? active : null
	const anchorContext = useMemo(
		() => ({
			threads: commentThreads,
			activeId: activeAnchorId,
			revisionId,
			onSelect: onSelectThread,
			onComment: canComment ? onStartComment : undefined,
		}),
		[
			commentThreads,
			activeAnchorId,
			revisionId,
			onSelectThread,
			canComment,
			onStartComment,
		],
	)
	const scrollToActiveAnchor = useEffectEvent(() => {
		if (!open || !active) return
		const thread = commentThreads.find((item) => item.id === active)
		if (
			!thread ||
			thread.outdated ||
			(thread.anchor.kind !== 'image' && thread.anchor.kind !== 'csv')
		)
			return
		documentRoot.current
			?.querySelector(`[data-file-anchor-thread~="${CSS.escape(active)}"]`)
			?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
	})
	useLayoutMeasure(scrollToActiveAnchor, [active, open])

	// "Saved" answers a question only for someone who can change the file here.
	const savable = !!access?.write && !props.binary
	const syncStatusLabel = {
		saved: savable ? 'Saved' : '',
		offline: state.locallySaved ? 'Saved on this device' : 'Changes pending',
		pending: 'Saving…',
		forbidden: 'Access changed',
		error: 'Sync failed',
		connecting: 'Connecting…',
	}[state.status]
	const toolbar = (
		<PresenceClock>
			{() => {
				const sortedActors = [...actors].sort(
					(a, b) =>
						Number(isActive(b.id)) - Number(isActive(a.id)) ||
						b.lastSeen - a.lastSeen,
				)
				return (
					<div
						data-file-presence=""
						data-portal-mounted={!!toolbarHost}
						css={{
							display: 'flex',
							alignItems: 'center',
							gap: spacing.sm,
							position: 'relative',
						}}
					>
						<div
							css={{
								display: 'flex',
								justifyContent: 'flex-end',
								alignItems: 'center',
								gap: spacing.sm,
								flexShrink: 0,
								width: `calc(${(desktopAvatarLimit + 1) * avatarSize}px + ${desktopAvatarLimit} * ${spacing.sm})`,
								[mq.mobile]: {
									// A phone toolbar has no room to hold for people who are not here.
									display: sortedActors.length ? undefined : 'none',
									width: `calc(${(mobileAvatarLimit + 1) * avatarSize}px + ${mobileAvatarLimit} * ${spacing.sm})`,
									[`& > [data-presence-avatar]:nth-of-type(n+${mobileAvatarLimit + 1})`]:
										{ display: 'none' },
								},
							}}
						>
							{sortedActors.slice(0, desktopAvatarLimit).map((p) => {
								const canJump = participantCanJump(p.id)
								const active = isActive(p.id)
								const mark =
									p.actor.kind === 'agent'
										? filePresenceMark(p.actor.clientKind)
										: null
								const name = mark?.label ?? p.actor.name
								const label = `${name}, ${active ? (mark && p.actor.clientKind !== 'kody-cli' ? 'working now' : 'here now') : time(p.lastSeen)}`
								return (
									// oxlint-disable-next-line kody-custom/prefer-shared-button -- presence avatar chip
									<button
										key={p.id}
										data-presence-avatar=""
										aria-label={canJump ? `Jump to ${label}` : label}
										title={canJump ? `Jump to ${name}` : label}
										css={avatarButtonCss}
										onClick={() => {
											if (canJump && jumpToParticipant(p.id)) setPeople(false)
											else setPeople(!people)
										}}
									>
										<span
											css={{
												width: avatarSize,
												height: avatarSize,
												borderRadius: '50%',
												display: 'grid',
												placeItems: 'center',
												background: colors.borderSubtle,
												border: `1px solid ${active ? actorColor(p.id) : colors.border}`,
												opacity: active ? 1 : participantOpacity(p.lastSeen),
											}}
										>
											{mark
												? renderIcon(mark.icon, { size: '1rem' })
												: p.actor.name.slice(0, 1).toUpperCase()}
										</span>
										{active && (
											<span
												css={{
													position: 'absolute',
													bottom: 0,
													right: 0,
													width: 6,
													height: 6,
													borderRadius: '50%',
													background: colors.primary,
												}}
											/>
										)}
									</button>
								)
							})}
							{actors.length > 0 && (
								<Button
									variant="ghost"
									size="xs"

									aria-label="People and agents"
									aria-expanded={people}
									title="People and agents"
									css={{
										width: avatarSize,
										minWidth: avatarSize,
										paddingInline: 0,
									}}
									onClick={() => setPeople(!people)}
								>
									<span css={{ [mq.mobile]: { display: 'none' } }}>
										{presenceOverflowLabel(actors.length, desktopAvatarLimit)}
									</span>
									<span
										css={{
											display: 'none',
											[mq.mobile]: { display: 'inline' },
										}}
									>
										{presenceOverflowLabel(actors.length, mobileAvatarLimit)}
									</span>
								</Button>
							)}
						</div>
						<span
							role="status"
							css={{
								fontSize: typography.fontSize.xs,
								color: colors.textMuted,
								// Stays rendered so a later status is announced; gives back the row gap.
								'&:empty': { marginInlineStart: `calc(-1 * ${spacing.sm})` },
							}}
						>
							{state.message ? (
								<Popover.Root>
									<Popover.Trigger css={[ghostXsCss, { color: colors.danger }]}>
										{renderIcon('warning-triangle', { size: '1rem' })}
										{state.status === 'forbidden'
											? 'Access changed'
											: state.status === 'error'
												? 'Sync failed'
												: 'Comment not saved'}
									</Popover.Trigger>
									<Popover.Portal>
										<Popover.Positioner
											align="end"
											sideOffset={6}
											css={overlayPositionerCss}
										>
											<Popover.Popup
												aria-label="File sync details"
												css={{
													...overlayPopupCss,
													...stackCss('sm'),
													width: 320,
													padding: spacing.md,
												}}
											>
												<p css={{ margin: 0 }}>{state.message}</p>
												<div
													css={{
														display: 'flex',
														flexWrap: 'wrap',
														gap: spacing.xs,
													}}
												>
													<Button
														variant="ghost"
														size="xs"
														onClick={() => client.retry()}
													>
														{state.status === 'error' ||
														state.status === 'forbidden'
															? 'Retry sync'
															: 'Dismiss'}
													</Button>
													{props.canManageStorage &&
														/storage|allowance|checkpoint/i.test(
															state.message,
														) && (
															<Popover.Close
																css={ghostXsCss}
																onClick={() => setStorageOpen(true)}
															>
																Storage settings
															</Popover.Close>
														)}
													<Button
														variant="ghost"
														size="xs"

														onClick={() => {
															let draft = content
															try {
																draft = collaborativeContent(
																	client.doc,
																	props.mediaType,
																)
															} catch {}
															const url = URL.createObjectURL(
																new Blob([draft], { type: 'text/plain' }),
															)
															const link = document.createElement('a')
															link.href = url
															link.download = `${props.name}.draft`
															link.click()
															setTimeout(() => URL.revokeObjectURL(url), 1000)
														}}
													>
														Download draft
													</Button>
												</div>
											</Popover.Popup>
										</Popover.Positioner>
									</Popover.Portal>
								</Popover.Root>
							) : (
								syncStatusLabel
							)}
						</span>
						<Button
							variant="ghost"
							size="xs"

							onClick={(event) => {
								if (open) closeComments()
								else {
									returnFocus.current = event.currentTarget
									setComposing(false)
									setActive(null)
									setOpen(true)
								}
							}}
							aria-expanded={open}
							aria-label="Comments"
						>
							<CommentIcon />
							{openThreadCount(threads, !!state.snapshot?.nextCursor)}
						</Button>
						{people && (
							<div
								css={{
									position: 'absolute',
									top: '100%',
									right: 0,
									zIndex: 40,
									...stackCss('sm'),
									width: 260,
									padding: spacing.md,
									border: `1px solid ${colors.border}`,
									borderRadius: 8,
									background: colors.surface,
									boxShadow: '0 5px 18px #0002',
								}}
							>
								<div
									css={{
										display: 'flex',
										justifyContent: 'space-between',
										alignItems: 'center',
									}}
								>
									<strong>People & agents</strong>
									<Button
										variant="ghost"
										size="xs"
										iconOnly

										onClick={() => setPeople(false)}
										aria-label="Close participants"
									>
										×
									</Button>
								</div>
								{sortedActors.map((p) => (
									<div
										key={p.id}
										css={{
											display: 'flex',
											justifyContent: 'space-between',
											gap: spacing.sm,
											paddingBlock: spacing.xs,
										}}
									>
										<span>
											{p.actor.kind === 'agent'
												? filePresenceMark(p.actor.clientKind).label
												: p.actor.name}
											{p.actor.kind === 'agent' && (
												<small
													css={{ display: 'block', color: colors.textMuted }}
												>
													For{' '}
													{p.actor.personId === state.snapshot?.actor.personId
														? 'you'
														: p.actor.name.replace('’s agent', '')}
												</small>
											)}
										</span>
										<div
											css={{
												display: 'flex',
												alignItems: 'center',
												gap: spacing.sm,
											}}
										>
											<small css={{ color: colors.textMuted }}>
												{isActive(p.id)
													? (live.get(p.id)?.state ?? 'working')
													: time(p.lastSeen)}
											</small>
											{participantCanJump(p.id) && (
												<Button
													variant="ghost"
													size="xs"
													iconOnly

													aria-label={`Jump to ${p.actor.kind === 'agent' ? filePresenceMark(p.actor.clientKind).label : p.actor.name}`}
													onClick={() => jumpToParticipant(p.id)}
												>
													↗
												</Button>
											)}
										</div>
									</div>
								))}
							</div>
						)}
					</div>
				)
			}}
		</PresenceClock>
	)
	if (!state.ready && ['error', 'forbidden'].includes(state.status))
		return (
			<div role="alert">
				{state.message}
				<Button variant="ghost" size="xs" onClick={() => client.retry()}>
					Reconnect
				</Button>
			</div>
		)
	const displayedContent = state.ready ? content : props.content
	return (
		<>
			{toolbarHost ? createPortal(toolbar, toolbarHost) : null}
			{storageOpen && (
				<FileStorageSettings
					orgSlug={props.orgSlug}
					onClose={() => {
						setStorageOpen(false)
						client.retry()
					}}
				/>
			)}
			<div
				css={{
					display: 'grid',
					gridTemplateColumns: open
						? 'minmax(0,1fr) minmax(0,300px)'
						: 'minmax(0,1fr) minmax(0,0px)',
					gridTemplateRows:
						isImage || fillDocument || props.fillPane
							? 'minmax(0, 1fr)'
							: undefined,
					columnGap: open ? 24 : 0,
					transition: `grid-template-columns ${commentsSlideMs}ms ease, column-gap ${commentsSlideMs}ms ease`,
					'@media(prefers-reduced-motion:reduce)': { transition: 'none' },
					alignItems: 'stretch',
					minHeight: 0,
					height: fillDocument || props.fillPane ? undefined : '100%',
					flex: fillDocument || props.fillPane ? 1 : undefined,
					'@media(max-width:760px)': { gridTemplateColumns: 'minmax(0,1fr)' },
				}}
			>
				<FileAnchorContext value={anchorContext}>
					<ContextMenuSurface
						allowTextEditing
						resolve={(target) => {
							if (!access?.comment) return
							const anchor = contextCommentAnchor(target)
							return [
								{
									id: 'comment-file',
									label: 'Comment',
									run: () => startComment(anchor),
								},
							]
						}}
					>
						<div
							ref={documentRoot}
							css={{
								// A viewer's loading mark takes the whole pane, so it stays
								// in the middle, where "Connecting to file" was before it.
								...(viewerKind &&
									props.renderPreview && {
										'& > .kody-loading': { height: '100%' },
									}),
								minWidth: 0,
								width: '100%',
								marginInline: 'auto',
								position: 'relative',
								...((isImage || fillDocument || props.fillPane) && {
									minHeight: 0,
									display: 'flex',
									flexDirection: 'column',
								}),
							}}
						>
							{props.title && (
								<div
									css={
										props.mediaType === workspacePageMediaType
											? pageColumn
											: undefined
									}
								>
									{props.title}
								</div>
							)}
							{isVideo || isAudio ? (
								<VideoCommentPlayer
									key={props.revisionId}
									video={video}
									audio={isAudio}
									src={fileAssetUrl(
										props.orgSlug,
										props.fileId,
										props.revisionId,
									)}
									download={fileAssetUrl(
										props.orgSlug,
										props.fileId,
										props.revisionId,
										true,
									)}
									name={props.name}
									threads={videoThreads}
									activeId={open ? active : null}
									onSelect={selectThread}
									onComment={
										access?.comment
											? (timeMs) =>
													startComment(
														isAudio
															? { kind: 'audio', timeMs, revisionId }
															: { kind: 'video', timeMs },
													)
											: undefined
									}
								/>
							) : props.mediaType === workspacePresentationMediaType ? (
								<WorkspacePresentationView
									fileId={props.fileId}
									onShare={props.onSharePresentation}
									onComment={access?.comment ? startComment : undefined}
									commentJump={presentationJump}
									showNotes
									onSlideEdit={
										access?.write &&
										(state.status === 'saved' || state.status === 'pending')
											? (operation) =>
													patchCollaborativePresentationSlide(
														client.doc,
														operation,
													)
											: undefined
									}
									onNoteChange={
										access?.write &&
										(state.status === 'saved' || state.status === 'pending')
											? (slideId, fragment, text) =>
													updateCollaborativePresentationNote(
														client.doc,
														slideId,
														fragment,
														text,
													)
											: undefined
									}
									orgSlug={props.orgSlug}
									content={content}
									name={props.name}
									presenters={participants.filter(
										(person) =>
											person.sessionId !== client.sessionId &&
											person.presentingSlideId,
									)}
									onPresent={
										access?.write
											? (slideId, fragment) =>
													client.setPresentingSlide(slideId, fragment)
											: undefined
									}
								/>
							) : isWorkbook ? (
								<WorkspaceWorkbookGrid
									name={props.name}
									filterViewId={props.workbookFilterView}
									rangeLink={props.workbookRange}
									sheetLink={props.workbookSheet}
									onCopySheetToWorkbook={props.onCopyWorkbookSheet}
									sheetCopyDestinations={props.sheetCopyDestinations}
									onCopySheetToExistingWorkbook={
										props.onCopySheetToExistingWorkbook
									}
									workbookHref={`/@${props.orgSlug}/-/files?file=${props.fileId}`}
									fill
									content={content}
									history={
										workbookHistory?.manager.doc === client.doc &&
										access?.write &&
										(state.status === 'saved' || state.status === 'pending')
											? {
													canUndo: workbookHistory.canUndo,
													canRedo: workbookHistory.canRedo,
													undo: () =>
														runWorkbookHistory(workbookHistory.manager, 'undo'),
													redo: () =>
														runWorkbookHistory(workbookHistory.manager, 'redo'),
												}
											: undefined
									}
									onAddSheets={
										access?.write &&
										(state.status === 'saved' || state.status === 'pending')
											? (sheets, namedRanges, afterSheetId) =>
													addCollaborativeWorkbookSheets(
														client.doc,
														sheets,
														namedRanges,
														afterSheetId,
													)
											: undefined
									}
									onDeleteSheet={
										access?.write && state.status === 'saved'
											? deleteWorkbookSheetOnline
											: undefined
									}
									onRenameSheet={
										access?.write &&
										(state.status === 'saved' || state.status === 'pending')
											? (sheetId, name) =>
													renameCollaborativeWorkbookSheet(
														client.doc,
														sheetId,
														name,
													)
											: undefined
									}
									onMoveSheet={
										access?.write &&
										(state.status === 'saved' || state.status === 'pending')
											? (move) =>
													moveCollaborativeWorkbookSheet(client.doc, move)
											: undefined
									}
									onSheetTabColor={
										access?.write &&
										(state.status === 'saved' || state.status === 'pending')
											? (sheetId, color) =>
													setCollaborativeWorkbookSheetTabColor(
														client.doc,
														sheetId,
														color,
													)
											: undefined
									}
									onSheetVisibility={
										access?.write &&
										(state.status === 'saved' || state.status === 'pending')
											? (sheetId, hidden) =>
													setCollaborativeWorkbookSheetHidden(
														client.doc,
														sheetId,
														hidden,
													)
											: undefined
									}
									onGridlinesChange={
										access?.write &&
										(state.status === 'saved' || state.status === 'pending')
											? (sheetId, visible) =>
													setCollaborativeWorkbookGridlines(
														client.doc,
														sheetId,
														visible,
													)
											: undefined
									}
									onLineVisibility={
										access?.write &&
										(state.status === 'saved' || state.status === 'pending')
											? (change) =>
													setCollaborativeWorkbookLineVisibility(
														client.doc,
														change,
													)
											: undefined
									}
									onLineGroup={
										access?.write &&
										(state.status === 'saved' || state.status === 'pending')
											? (change) =>
													setCollaborativeWorkbookLineGroup(client.doc, change)
											: undefined
									}
									onMergesChange={
										access?.write &&
										(state.status === 'saved' || state.status === 'pending')
											? (change) =>
													setCollaborativeWorkbookMerges(client.doc, change)
											: undefined
									}
									onColumnResize={
										access?.write &&
										(state.status === 'saved' || state.status === 'pending')
											? (change) =>
													resizeCollaborativeWorkbookColumn(client.doc, change)
											: undefined
									}
									onRowResize={
										access?.write &&
										(state.status === 'saved' || state.status === 'pending')
											? (change) =>
													resizeCollaborativeWorkbookRow(client.doc, change)
											: undefined
									}
									onDeleteLines={
										access?.write && state.status === 'saved'
											? deleteWorkbookLinesOnline
											: undefined
									}
									onInsertLines={
										access?.write && state.status === 'saved'
											? insertWorkbookLinesOnline
											: undefined
									}
									onAppendLine={
										access?.write &&
										(state.status === 'saved' || state.status === 'pending')
											? (sheetId, axis, count) =>
													appendCollaborativeWorkbookLine(
														client.doc,
														sheetId,
														axis,
														count,
													)
											: undefined
									}
									onNameRange={
										access?.write &&
										(state.status === 'saved' || state.status === 'pending')
											? (range) =>
													addCollaborativeWorkbookNamedRange(client.doc, range)
											: undefined
									}
									onChangeNamedRange={
										access?.write &&
										(state.status === 'saved' || state.status === 'pending')
											? (name, range) =>
													changeCollaborativeWorkbookNamedRange(
														client.doc,
														name,
														range,
													)
											: undefined
									}
									onPasteDropdowns={
										access?.write &&
										(state.status === 'saved' || state.status === 'pending')
											? (sheetId, rules) =>
													pasteCollaborativeWorkbookDropdowns(
														client.doc,
														sheetId,
														rules,
													)
											: undefined
									}
									onDropdownChange={
										access?.write &&
										(state.status === 'saved' || state.status === 'pending')
											? (sheetId, id, rule) =>
													setWorkbookDropdown(client.doc, sheetId, id, rule)
											: undefined
									}
									onPasteConditionalFormats={
										access?.write &&
										(state.status === 'saved' || state.status === 'pending')
											? (sheetId, rules) =>
													pasteCollaborativeWorkbookConditionalFormats(
														client.doc,
														sheetId,
														rules,
													)
											: undefined
									}
									onConditionalFormat={
										access?.write &&
										(state.status === 'saved' || state.status === 'pending')
											? (sheetId, id, rule, placement) =>
													setWorkbookConditionalFormat(
														client.doc,
														sheetId,
														id,
														rule,
														placement,
													)
											: undefined
									}
									onPivotChange={
										access?.write &&
										(state.status === 'saved' || state.status === 'pending')
											? (sheetId, id, pivot) =>
													setCollaborativeWorkbookPivot(
														client.doc,
														sheetId,
														id,
														pivot,
													)
											: undefined
									}
									onFilterViewChange={
										access?.write &&
										(state.status === 'saved' || state.status === 'pending')
											? (sheetId, id, view) =>
													setCollaborativeWorkbookFilterView(
														client.doc,
														sheetId,
														id,
														view,
													)
											: undefined
									}
									onChartChange={
										access?.write &&
										(state.status === 'saved' || state.status === 'pending')
											? (sheetId, chartId, chart) =>
													setCollaborativeWorkbookChart(
														client.doc,
														sheetId,
														chartId,
														chart,
													)
											: undefined
									}
									onFreeze={
										access?.write &&
										(state.status === 'saved' || state.status === 'pending')
											? (sheetId, axis, count) =>
													setCollaborativeWorkbookFreeze(
														client.doc,
														sheetId,
														axis,
														count,
													)
											: undefined
									}
									onCellBatchesChange={
										access?.write &&
										(state.status === 'saved' || state.status === 'pending')
											? (batches) =>
													updateCollaborativeWorkbookCellBatches(
														client.doc,
														batches,
													)
											: undefined
									}
									onMoveRange={
										access?.write &&
										(state.status === 'saved' || state.status === 'pending')
											? (data) =>
													moveCollaborativeWorkbookRange(client.doc, data)
											: undefined
									}
									onPasteRange={
										access?.write &&
										(state.status === 'saved' || state.status === 'pending')
											? (data) =>
													pasteCollaborativeWorkbookCells(client.doc, data)
											: undefined
									}
									onImportData={
										access?.write &&
										(state.status === 'saved' || state.status === 'pending')
											? (data) =>
													importCollaborativeWorkbookData(client.doc, data)
											: undefined
									}
									onCellsChange={
										access?.write &&
										(state.status === 'saved' || state.status === 'pending')
											? (sheetId, cells) =>
													updateCollaborativeWorkbookCells(
														client.doc,
														sheetId,
														cells,
													)
											: undefined
									}
								/>
							) : props.mediaType === workspacePageMediaType ? (
								<WorkspacePageEditor
									pageId={props.fileId}
									orgSlug={props.orgSlug}
									key={state.ready ? 'live' : 'preview'}
									content={displayedContent}
									collaboration={state.ready ? client : undefined}
									threads={threads}
									activeThreadId={open ? active : null}
									draftAnchor={composing ? anchor : undefined}
									onSelectThread={onSelectThread}
									onChange={
										state.ready &&
										access?.write &&
										!['forbidden', 'error'].includes(state.status)
											? setContent
											: undefined
									}
									files={props.files}
									linkFiles={props.linkFiles}
									renderFile={
										state.ready ? props.renderFile : props.renderPreviewFile
									}
									onSuggest={
										access?.comment
											? async (target, replacement) => {
													const threadId = crypto.randomUUID()
													await client.comment({
														kind: 'suggest',
														operationId: crypto.randomUUID(),
														threadId,
														commentId: crypto.randomUUID(),
														target,
														replacement,
														body: '',
													})
													setError('')
													setAnchor(target)
													setActive(threadId)
													setComposing(false)
													setOpen(true)
												}
											: undefined
									}
									loadLinkTitle={props.loadLinkTitle}
									onComment={access?.comment ? startComment : undefined}
								/>
							) : (
								(props.renderPreview?.(displayedContent) ??
								props.children ?? (
									<CollaborativeTextEditor
										client={client}
										content={displayedContent}
										participants={participants}
										activeAnchor={open ? anchor : undefined}
										threads={threads}
										activeThreadId={open ? active : null}
										onSelectThread={selectThread}
										onComment={access?.comment ? startComment : undefined}
										readOnly={
											!access?.write ||
											['forbidden', 'error'].includes(state.status)
										}
									/>
								))
							)}
							<div
								css={
									props.mediaType === workspacePageMediaType
										? pageColumn
										: { display: 'contents' }
								}
							>
								{props.mediaType === workspacePageMediaType &&
									props.pageChildren}
								{access?.comment && !isVideo && !fillDocument && (
									<Button
										variant="ghost"
										size="xs"
										css={{ alignSelf: 'start', flexShrink: 0 }}
										onClick={() => startComment({ kind: 'file' })}
									>
										<CommentIcon /> Comment
									</Button>
								)}
							</div>
						</div>
					</ContextMenuSurface>
				</FileAnchorContext>
				{(open || closingComments) && state.snapshot && (
					<div
						inert={!open}
						css={{
							minWidth: 0,
							overflowX: 'clip',
							'& > aside': {
								minWidth: 300,
								height: '100%',
								// A full-bleed viewer (HTML, image, video) gives the page no
								// padding, so the panel keeps its own gutter at the edge.
								'[data-workspace-media] &': {
									paddingInlineEnd: 'var(--workspace-panel-gutter)',
								},
								transition: `transform ${commentsSlideMs}ms ease`,
								transform: open ? 'translateX(0)' : 'translateX(100%)',
								'@starting-style': { transform: 'translateX(100%)' },
								'@media(prefers-reduced-motion:reduce)': { transition: 'none' },
								'@media(max-width:760px)': {
									minWidth: 0,
									height: 'auto',
									transform: open ? 'translateY(0)' : 'translateY(100%)',
									'@starting-style': { transform: 'translateY(100%)' },
								},
							},
							'@media(max-width:760px)': { display: 'contents' },
						}}
					>
						<FileComments
							threads={commentThreads}
							comments={comments}
							actor={state.snapshot!.actor}
							actors={[
								state.snapshot!.actor,
								...actors.map((person) => person.actor),
								...comments.map((comment) => comment.author),
							]}
							canComment={!!access?.comment}
							canDecideSuggestions={!!access?.write}
							showSuggestionFilter={props.mediaType === workspacePageMediaType}
							manage={!!access?.manage}
							notifications={state.snapshot?.notifications ?? []}
							activeId={active}
							composing={composing}
							anchor={anchor}
							draftScope={`kody.comment-draft:${props.personId}:${props.orgSlug}:${props.fileId}`}
							onSelect={selectThread}
							onCreated={(id, value) => {
								setActive(id)
								setAnchor(value)
								setComposing(false)
							}}
							onBack={() => {
								setActive(null)
								setComposing(false)
								setAnchor({ kind: 'file' })
								setError('')
							}}
							onClose={closeComments}
							onNew={() => startComment({ kind: 'file' })}
							run={command}
							commandError={error}
							documentRoot={documentRoot}
							moreThreads={!!state.snapshot?.nextCursor}
							moreComments={
								!!(active && state.snapshot?.commentCursors[active])
							}
							loadThreads={() => client.loadMoreThreads()}
							loadComments={() =>
								active ? client.loadMoreComments(active) : Promise.resolve()
							}
							status={state.status}
						/>
					</div>
				)}
			</div>
		</>
	)
}

const fileRooms = new Map<string, { room: FileRoomClient; holders: number }>()
const pageContentRefreshMs = 250
const revisionBoundAnchorKinds = new Set<CommentAnchor['kind']>([
	'video',
	'audio',
	'image',
	'json',
	'csv',
])

/** A callback with a stable identity that always runs the latest render's handler. */
function useLatestCallback<Args extends Array<unknown>, Result>(
	callback: (...args: Args) => Result,
) {
	const latest = useRef(callback)
	latest.current = callback
	return useCallback((...args: Args) => latest.current(...args), [])
}

/** One started room per file and person, disposed when its last view unmounts. */
function useFileRoom(orgSlug: string, fileId: string, personId: string) {
	const key = JSON.stringify([orgSlug, fileId, personId])
	const subscribe = useCallback(() => {
		let entry = fileRooms.get(key)
		if (!entry) {
			entry = {
				room: new FileRoomClient(orgSlug, fileId, personId),
				holders: 0,
			}
			fileRooms.set(key, entry)
			void entry.room.start()
		}
		entry.holders += 1
		const held = entry
		return () => {
			held.holders -= 1
			if (held.holders > 0) return
			fileRooms.delete(key)
			held.room.dispose()
		}
	}, [key, orgSlug, fileId, personId])
	return useSyncExternalStore(
		subscribe,
		() => fileRooms.get(key)?.room ?? null,
		() => null,
	)
}
