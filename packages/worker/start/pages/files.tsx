/** @jsxImportSource @emotion/react */
import { toast } from '#client/toast.ts'
import { PageBacklinks } from './workspace-page-backlinks.tsx'
import { WorkspacePageTemplateDialog } from './workspace-page-template-dialog.tsx'
import { WorkspacePresentationView } from './workspace-presentation-view.tsx'
import { SyncedPageBlock } from './synced-page-block.tsx'
import { useFileRevisionObserver } from './file-revision-observer.ts'
import { useFilesCatalog } from './use-files-catalog.ts'
import { useFileStorageUsage } from './file-storage-usage.ts'
import { listVersionChoices } from './file-version-labels.ts'
import { WorkspaceWorkbookGrid } from './lazy-workspace-workbook-grid.tsx'
import { presentationSlideFromLayout } from '#universal/presentation-slide-layouts.ts'
import { workspacePresentationMediaType } from '#universal/workspace-presentation.ts'
import {
	createWorkspaceWorkbook,
	type WorkspaceWorkbook,
	workspaceWorkbookMediaType,
} from '#universal/workspace-workbook.ts'
import { appHotkeys } from '../commands/hotkeys.ts'
import { ShortcutContext } from '../commands/shortcut-context.tsx'
import { Button } from '../components/button.tsx'
import {
	Menu,
	MenuContent,
	MenuItem,
	MenuSeparator,
	MenuTrigger,
} from '../components/menu.tsx'
import { FileGlyph } from '../components/file-glyph.tsx'
import { renderIcon } from '../components/icon.tsx'
import { WorkspaceFileStatus } from './workspace-file-status.tsx'
import { workspaceProse, workspaceMarkdownCss } from './workspace-prose.ts'
import {
	RecordTable,
	RecordTableSearch,
	type RecordTableRow,
} from './record-table.tsx'
import {
	compareNaturalText,
	type RecordTableState,
} from './record-table-model.ts'
import { selectionAfterTrash } from './workspace-trash-selection.ts'
import { useFileItemHotkeys } from '../components/use-file-item-hotkeys.ts'
import { workspaceUploadTarget } from '../components/workspace-upload-target.ts'
import { useHotkey } from '@tanstack/react-hotkeys'
import {
	WorkspaceViewControls,
	ThumbnailSizeControl,
} from './workspace-view-controls.tsx'
import {
	useFileBrowserPreferences,
	workspaceBrowserSelection,
} from '../components/use-file-browser-preferences.ts'
import {
	WorkspaceEmptyFolder,
	WorkspaceEmptyFolderActions,
	WorkspaceEmptyPreview,
	WorkspaceEmptyTrash,
} from './workspace-empty-folder.tsx'
import { FilesExplorerRows } from './files-explorer-rows.tsx'
import { WorkspaceHeader } from './workspace-header.tsx'
import {
	WorkspaceBreadcrumbs,
	workspaceFileAncestors,
} from './workspace-breadcrumbs.tsx'
import { WorkspaceStorageControls } from './workspace-storage-controls.tsx'
import { WorkspaceFileMessage } from './workspace-file-message.tsx'
import { fileStorageQuotaError } from '#universal/file-storage.ts'
import { WorkspaceGallery } from './workspace-gallery.tsx'
import {
	WorkspaceFileBrowser,
	packagesFolder,
	WorkspaceIconGrid,
} from './workspace-file-browser.tsx'
import {
	WorkspacePackages,
	useWorkspacePackages,
	packagesDirectoryHref,
	repoWorkspaceHref,
} from './workspace-packages.tsx'
import { SelectCombobox } from '../components/select-combobox.tsx'
import {
	WorkspaceCreateMenu,
	workspaceNewPageHref,
} from '../components/workspace-create-menu.tsx'
import {
	uploadManagedFile,
	UploadError,
} from '../components/managed-file-upload.ts'
import { useWorkspaceUploads } from '../components/workspace-uploads.tsx'
import { WorkspaceExplorerLayout } from '../components/workspace-explorer-layout.tsx'
import { useHydrated } from '../components/use-hydrated.ts'
import { LoadingIndicator } from '../components/loading-indicator.tsx'
import { detectFileMediaType, fileViewerKind } from '#universal/file-viewers.ts'
import {
	lazy,
	Suspense,
	useCallback,
	useEffectEvent,
	useMemo,
	useRef,
	useState,
	type ReactNode,
	type RefObject,
} from 'react'
import {
	useExternalInstanceSync,
	useLayoutMeasure,
	useResourceLifetime,
} from '../lib/primitives.ts'
import { isNotFound, useBlocker, useRouter } from '@tanstack/react-router'
import { createClientOnlyFn } from '@tanstack/react-start'
import { loadWorkspaceRepoFiles } from '#start/server/package-files'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import { usePageInvalidation } from '../page-invalidation.ts'
import {
	filesAccessResources,
	filesDocumentQuery,
	filesEmbedQuery,
	filesPageResources,
	withLatestFileMetadata,
} from '../files-query.ts'
import { parseWorkbookRangeLink } from '#universal/workbook-range-link.ts'
import { useQuery } from '@tanstack/react-query'
import {
	type loadFilesPage,
	saveFile,
	importWorkspacePowerPoint,
	appendWorkbookSheet,
	manageWorkspaceFile,
	deleteTrashedFile,
	readFileRevision,
	readFileHistory,
	readFilePreview,
	readPageLinkTitle,
} from '#start/server/files'
import { useWorkspaceAppLink } from '../workspace-layout-context.ts'
import { routes } from '#universal/routes.ts'
import { bytesToBase64 } from '@kody-internal/shared/base64.ts'
import {
	textFileByteLimit,
	fileContentSchema,
	type FileMetadata,
} from '#universal/files.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { getControlCornerCss } from '#universal/styles/style-primitives.ts'
import {
	workspaceDirectoryMediaType,
	isWorkspaceContainer,
	pageFileLink,
	type PageFileReference,
	workspacePageMediaType,
	workspacePageMarkdown,
	workspacePagePrintDocument,
	writeWorkspacePage,
	readWorkspacePage,
} from '#universal/workspace-page.ts'
import {
	ContextMenuSurface,
	type ContextAction,
} from '../components/context-menu-surface.tsx'
import { FileStorageSettings } from './lazy-file-storage-settings.tsx'
const FileActionDialog = import.meta.env.SSR
	? null
	: lazy(() =>
			import('./file-action-dialog.tsx').then(({ FileActionDialog }) => ({
				default: FileActionDialog,
			})),
		)
const PagePrintDialog = import.meta.env.SSR
	? null
	: lazy(() =>
			import('./page-print-dialog.tsx').then(({ PagePrintDialog }) => ({
				default: PagePrintDialog,
			})),
		)
const FilePermissionsPanel = import.meta.env.SSR
	? null
	: lazy(() => import('./file-permissions-panel.tsx'))
import {
	HtmlPreview,
	readHtmlPreviewAsset,
	type HtmlPreviewAssetResolver,
} from './file-viewers/html-file-viewer.tsx'
import { CsvPreview } from './file-viewers/csv-file-viewer.tsx'
import { FileViewer } from './file-viewers/file-viewer.tsx'
import { fileAssetUrl } from '#universal/file-assets.ts'
import { resolveFolderPreviewFile } from '#universal/html-preview.ts'
// The server renders “Connecting to file” until the browser hydrates.
const CollaborativeFileView = lazy(
	createClientOnlyFn(() => import('./collaborative-file-view.tsx')),
)
const WorkspacePageEditor = lazy(() =>
	import('./workspace-page-editor.tsx').then((module) => ({
		default: module.WorkspacePageEditor,
	})),
)
const MarkdownPreview = lazy(
	() => import('./file-viewers/markdown-file-viewer.tsx'),
)
import { SiteLink } from '../components/site-link.tsx'
import { Input, Select } from '../components/input.tsx'

const loadLinkTitle = (url: string) => readPageLinkTitle({ data: { url } })

type PageData = Extract<
	Awaited<ReturnType<typeof loadFilesPage>>,
	{ enabled: true }
>
const fileDate = new Intl.DateTimeFormat('en-US', {
	month: 'short',
	day: 'numeric',
	timeZone: 'UTC',
})

// Dense explorer rows are a fixed 28px, so touch keeps the same height.
const compactHeight = {
	minHeight: 28,
	'@media (any-pointer: coarse)': { minHeight: 28 },
}
const compactControl = {
	...compactHeight,
	padding: `${spacing.xs} ${spacing.sm}`,
	...getControlCornerCss('xs'),
	fontSize: typography.fontSize.xs,
}
const button = {
	...compactControl,
	boxShadow: 'none',
	'@media (hover: hover)': {
		'&:not(:disabled):hover': {
			background: 'color-mix(in srgb, currentColor 7%, transparent)',
		},
	},
}
const primary = { ...compactControl }
const hover = `color-mix(in srgb, ${colors.text} 7%, transparent)`

const iconPaths = {
	upload: 'M8 11V2.5m-3 3 3-3 3 3M3 10v3.5h10V10',
	open: 'M9 3h4v4m0-4L7 9m5 0v4H3V4h4',
	trash: 'M2 4h12M6 2h4M4 4l.5 10h7L12 4M6.5 6v5.5M9.5 6v5.5',
}

function WorkspaceIcon({ name }: { name: keyof typeof iconPaths }) {
	return (
		<svg
			aria-hidden="true"
			width="16"
			height="16"
			viewBox="0 0 16 16"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.35"
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			<path d={iconPaths[name]} />
		</svg>
	)
}

/** Explorer rows keep this much room for a chevron before the icon. */
const treeChevronSlot = 20

const iconButton = {
	display: 'inline-grid',
	placeItems: 'center',
	width: 28,
	...compactHeight,
	padding: 0,
}

const row = {
	display: 'flex',
	gap: spacing.sm,
	alignItems: 'center',
	flexWrap: 'wrap' as const,
}
const panel = {
	border: `1px solid ${colors.border}`,
	borderRadius: 12,
	padding: spacing.lg,
	minWidth: 0,
}
const sourceCss = {
	width: '100%',
	minHeight: '55vh',
	resize: 'vertical' as const,
	padding: `${spacing.md} ${spacing.md}`,
	border: 0,
	borderRadius: 5,
	background: colors.surface,
	color: colors.text,
	fontFamily: typography.fontFamilyMono,
	fontSize: typography.fontSize.sm,
	lineHeight: 1.65,
	boxSizing: 'border-box' as const,
}

export function FilesPage({
	data: initialData,
	initialCreating = false,
	initialPage,
	initialDirectory = false,
	showTrash = false,
	showPackages = false,
	repo,
	repoPath,
	repoOpen,
	parentId,
	collapsed,
	onToggleBranch,
	embedded = false,
	storageReturn,
	onDismissStorageReturn,
	finderActive,
	workbookFilterView,
	workbookRange,
	workbookSheet,
	onFinderSelectionChange,
}: {
	data: PageData
	embedded?: boolean
	storageReturn?: 'complete' | 'cancelled'
	onDismissStorageReturn?: () => void
	finderActive?: string
	workbookFilterView?: string
	workbookRange?: string
	workbookSheet?: string
	onFinderSelectionChange?: (id: string | undefined) => void
	initialCreating?: boolean
	initialPage?: { fileId: string; blockId: string }
	initialDirectory?: boolean
	showTrash?: boolean
	showPackages?: boolean
	repo?: string
	repoPath?: string
	repoOpen?: boolean
	parentId?: string
	collapsed: ReadonlySet<string>
	onToggleBranch: (id: string) => void
}) {
	const uploads = useWorkspaceUploads()
	const columnFocusHandoff = useRef<string | null>(null)
	const finderHover = useState(true)
	const fileSurface = useRef<HTMLElement>(null)
	const [browseDestination, setBrowseDestination] = useState<
		string | undefined | null
	>(null)
	const [dropTarget, setDropTarget] = useState<string | null>(null)
	const dragDepth = useRef(0)
	const [explorerVisible, setExplorerVisible] = useState(true)
	const [storageOpen, setStorageOpen] = useState(false)
	const { actorKey } = useMatchedPageScope()
	const [search, setSearch] = useState('')
	const catalog = useFilesCatalog(
		initialData,
		actorKey,
		search,
		showTrash,
		browseDestination ??
			parentId ??
			(initialData.selected &&
			isWorkspaceContainer(initialData.selected.file.mediaType)
				? initialData.selected.file.id
				: undefined),
	)
	const { data } = catalog
	const moreFiles = catalog.canLoad ? (
		<Button
			variant="ghost"
			size="sm"
			type="button"
			disabled={catalog.loading}
			onClick={catalog.load}
		>
			{catalog.loading
				? 'Loading files…'
				: catalog.error
					? 'Retry loading files'
					: search.trim()
						? 'More results'
						: 'Load more files'}
		</Button>
	) : null
	const refresh = usePageInvalidation(filesPageResources)
	const refreshAccess = usePageInvalidation(filesAccessResources)
	const invalidateBeforeNavigation = usePageInvalidation(filesPageResources, {
		refetchType: 'none',
		restartPendingReads: true,
	})
	const storage = useFileStorageUsage({
		actorKey,
		orgSlug: data.orgSlug,
		loaded: data.storage,
	})
	const storageControls = embedded ? undefined : (
		<WorkspaceStorageControls
			usage={storage.usage}
			writesEnabled={data.writes_enabled}
			onOpenSettings={
				data.canManageStorage ? () => setStorageOpen(true) : undefined
			}
		/>
	)
	const openStorage = data.canManageStorage
		? () => setStorageOpen(true)
		: undefined
	const selected = data.selected
	const canCreateIn = (id?: string) =>
		id
			? !!data.files.find((file) => file.id === id)?.access.write
			: data.can_create
	const explorerCreationParent =
		selected && isWorkspaceContainer(selected.file.mediaType)
			? selected.file.id
			: selected?.file.parentId

	const packagesExpanded = !collapsed.has('system:packages')
	const setPackagesExpanded = (expanded: boolean) => {
		if (expanded !== packagesExpanded) onToggleBranch('system:packages')
	}
	const packageDirectory = useWorkspacePackages(
		data.orgSlug,
		!embedded && ((packagesExpanded && explorerVisible) || showPackages),
	)
	const explorer = useCallback(
		(node: HTMLElement | null) => {
			// Only the explorer's own scroller moves. scrollIntoView also scrolls
			// the window whenever the explorer is not fully on screen.
			const box = node?.parentElement
			const row = node
				?.querySelector<HTMLElement>('[aria-current="page"]')
				?.getBoundingClientRect()
			if (!box || !row) return
			const view = box.getBoundingClientRect()
			if (row.top < view.top) box.scrollTop += row.top - view.top
			else if (row.bottom > view.bottom)
				box.scrollTop += row.bottom - view.bottom
		},
		// oxlint-disable-next-line react/exhaustive-deps -- a new selection scrolls its explorer row into view
		[selected?.file.id, selected?.file.parentId, selected?.file.name],
	)
	const binary = selected?.file.encoding === 'base64'
	const router = useRouter()
	const hydrated = useHydrated()
	const [name, setName] = useState(
		initialPage || initialDirectory ? '' : 'Untitled.md',
	)
	const [creating, setCreating] = useState(initialCreating)
	const [mediaType, setMediaType] = useState<FileMetadata['mediaType']>(
		initialDirectory
			? workspaceDirectoryMediaType
			: initialPage
				? workspacePageMediaType
				: 'text/markdown',
	)
	const [draft, setDraft] = useState(
		() =>
			selected?.file.content ??
			(initialPage
				? writeWorkspacePage([
						{ id: initialPage.blockId, kind: 'paragraph', text: '' },
					])
				: ''),
	)
	const [initialDraft] = useState(draft)
	const [saved, setSaved] = useState(selected?.file.content ?? '')
	const [base, setBase] = useState(
		selected?.file.headVersion ?? selected?.file.revisionId ?? null,
	)
	const [fileId] = useState(
		() => selected?.file.id ?? initialPage?.fileId ?? crypto.randomUUID(),
	)
	const [pendingWrite, setPendingWrite] = useState<{
		id: string
		content: string
		sourceRevision?: string
	} | null>(null)
	const [busy, setBusy] = useState(false)
	const [saving, setSaving] = useState(false)
	const savingLock = useRef(false)
	const uploadInput = useRef<HTMLInputElement>(null)
	const replacementInput = useRef<HTMLInputElement>(null)
	const [message, setMessage] = useState('')
	const [printSource, setPrintSource] = useState<string>()
	const [preview, setPreview] = useState(
		fileViewerKind(
			selected?.file.name ?? '',
			selected?.file.mediaType ?? '',
		) === 'json' ||
			['text/markdown', 'text/html', 'text/csv', 'image/svg+xml'].includes(
				selected?.file.mediaType ?? '',
			),
	)
	const isPage =
		(selected?.file.mediaType ?? mediaType) === workspacePageMediaType
	const embeddedFileIds = new Set(
		readWorkspacePage(draft)?.blocks.flatMap((block) =>
			block.kind === 'file' ? [block.fileId] : [],
		) ?? [],
	)
	const isDirectory =
		(selected?.file.mediaType ?? mediaType) === workspaceDirectoryMediaType
	const [historyOpen, setHistoryOpen] = useState(false)
	const [historical, setHistorical] = useState<{
		content: string
		id: string
	} | null>(null)
	const [conflict, setConflict] = useState<{
		content: string
		revisionId: string | null
	} | null>(null)
	const explorerRows = treeRows(data.files, search.trim(), collapsed)
	const explorerQuery = search.trim().toLowerCase()
	// Repositories load only while the row is open, so a closed row has nothing
	// to match and stays out of search results unless its own name matches.
	const packagesRowVisible =
		!explorerQuery ||
		'apps & packages'.includes(explorerQuery) ||
		(packagesExpanded &&
			(!packageDirectory.data ||
				packageDirectory.data.packages.some(
					(item) =>
						item.canOpenDetail !== false &&
						item.name.toLowerCase().includes(explorerQuery),
				)))
	const packagesListed = packagesExpanded && packagesRowVisible
	const explorerSearch = useRef<HTMLInputElement>(null)
	const [actionsOpen, setActionsOpen] = useState(false)
	const [templateDestination, setTemplateDestination] = useState<{
		parentId?: string
	}>()
	const hasPageTemplates = data.files.some(
		(file) => file.mediaType === workspacePageMediaType && !file.trashedAt,
	)
	const [contextAction, setContextAction] = useState<{
		item: PageData['files'][number]
		action: 'rename' | 'move' | 'trash' | 'delete' | 'details'
	} | null>(null)
	const [titleDraft, setTitleDraft] = useState<{ value: string } | null>(null)
	const [pendingTitle, setPendingTitle] = useState<typeof titleDraft>(null)
	const pendingManage = useRef<{ key: string; id: string } | null>(null)
	const [olderHistory, setOlderHistory] = useState<
		Record<
			string,
			{ revisions: FileMetadata['revisions']; cursor: string | null }
		>
	>({})
	const historyRows = selected
		? [
				...new Map(
					[
						...selected.file.revisions,
						...(olderHistory[selected.file.id]?.revisions ?? []),
					].map((revision) => [revision.id, revision]),
				).values(),
			].sort(
				(a, b) =>
					a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
			)
		: []
	const historyCursor = selected
		? (olderHistory[selected.file.id]?.cursor ??
			(olderHistory[selected.file.id] ? null : selected.file.historyCursor))
		: null
	const collaborationToolbar = useRef<HTMLDivElement | null>(null)
	const collaboration =
		!!selected &&
		!historical &&
		!creating &&
		!isDirectory &&
		data.collaborationEnabled

	const dirty =
		creating && isPage
			? Boolean(name.trim()) || draft !== initialDraft
			: draft !== saved || creating
	// With nothing unsaved, "Current version" is the head, so the head is not
	// listed a second time under its time.
	const versionHead =
		selected?.file.headVersion ?? selected?.file.revisionId ?? null
	const versionChoices = historyOpen
		? listVersionChoices(
				historyRows,
				dirty || historical?.id === versionHead ? null : versionHead,
			)
		: []
	const editable =
		data.writes_enabled &&
		!(selected?.file.collaboration && !data.collaborationEnabled) &&
		(creating ? canCreateIn(parentId) : selected?.access.write)
	const latestDraft = useRef(draft)
	useLayoutMeasure(() => {
		latestDraft.current = draft
	}, [draft])
	useBlocker({
		shouldBlockFn: async () => {
			if (!dirty) return false
			if (isPage && !creating && !historical && !busy && !conflict) {
				const content = draft
				if ((await save()) && latestDraft.current === content) return false
			}
			return !window.confirm('Discard your unsaved changes?')
		},
		enableBeforeUnload: dirty,
	})

	async function createOfficeFile(
		kind: 'workbook' | 'presentation',
		destination?: string,
		copy?: { name: string; content: WorkspaceWorkbook },
	) {
		if (
			savingLock.current ||
			busy ||
			dirty ||
			!data.writes_enabled ||
			!canCreateIn(destination)
		)
			return false
		savingLock.current = true
		setBusy(true)
		setMessage('')
		try {
			const id = crypto.randomUUID()
			const result = await saveFile({
				data: {
					orgSlug: data.orgSlug,
					input: {
						file_id: id,
						write_id: crypto.randomUUID(),
						name:
							kind === 'workbook'
								? (copy?.name ?? 'Untitled workbook')
								: 'Untitled presentation',
						media_type:
							kind === 'workbook'
								? workspaceWorkbookMediaType
								: workspacePresentationMediaType,
						parent_id: destination,
						content: JSON.stringify(
							kind === 'workbook'
								? (copy?.content ?? createWorkspaceWorkbook())
								: {
										version: 1,
										slides: [
											{
												...presentationSlideFromLayout({
													layout: 'title',
													title: 'Untitled presentation',
												}),
												title: 'Title slide',
											},
										],
									},
						),
					},
				},
			})
			if (!result.ok) {
				// "Try again" cannot work while the workspace is full.
				if (
					result.code === 'file_error' &&
					result.message === fileStorageQuotaError
				) {
					setMessage(fileStorageQuotaError)
					return false
				}
				throw new Error('Workbook creation failed.')
			}
			await invalidateBeforeNavigation()
			await router.navigate({ href: `/@${data.orgSlug}/-/files?file=${id}` })
			return true
		} catch {
			setMessage('Could not create the ' + kind + '. Try again.')
			return false
		} finally {
			savingLock.current = false
			setBusy(false)
		}
	}
	const copyWorkbookSheet =
		selected &&
		!historical &&
		data.writes_enabled &&
		canCreateIn(selected.file.parentId ?? undefined)
			? (name: string, content: WorkspaceWorkbook) =>
					createOfficeFile('workbook', selected.file.parentId ?? undefined, {
						name,
						content,
					})
			: undefined

	const sheetCopyDestinations = useMemo(() => {
		if (!selected || historical || !data.writes_enabled) return []
		const byId = new Map(data.files.map((file) => [file.id, file]))
		return data.files
			.filter(
				(file) =>
					file.id !== selected.file.id &&
					file.mediaType === workspaceWorkbookMediaType &&
					file.access.write,
			)
			.map((file) => ({
				id: file.id,
				label: [
					'Files',
					...workspaceFileAncestors(file, byId).map(({ name }) => name),
				].join(' / '),
			}))
			.sort((a, b) => a.label.localeCompare(b.label))
	}, [data.files, data.writes_enabled, historical, selected])

	async function copySheetToExistingWorkbook(
		destination: string,
		content: WorkspaceWorkbook,
	) {
		const { fileId, sheetId } = await appendWorkbookSheet({
			data: {
				orgSlug: data.orgSlug,
				fileId: destination,
				content: JSON.stringify(content),
			},
		})
		await invalidateBeforeNavigation()
		await router.navigate({
			href: `/@${data.orgSlug}/-/files?file=${fileId}&workbookSheet=${sheetId}`,
		})
	}

	async function save(content = draft, revisionId = base) {
		if (busy || savingLock.current || !editable) return
		if (!binary && !fileContentSchema.safeParse(content).success) {
			setMessage('Text files can contain at most 64 KiB.')
			return
		}
		if (creating && ((!isPage && !name.trim()) || name.trim().length > 200)) {
			setMessage('Enter a file name, up to 200 characters.')
			return
		}
		if (binary && !historical) setDraft(content)
		savingLock.current = true
		setSaving(true)
		setBusy(true)
		setMessage('')
		const write =
			pendingWrite?.content === content &&
			pendingWrite.sourceRevision === (binary ? historical?.id : undefined)
				? pendingWrite
				: {
						id: crypto.randomUUID(),
						content,
						sourceRevision: binary ? historical?.id : undefined,
					}
		setPendingWrite(write)
		try {
			const result = await saveFile({
				data: {
					orgSlug: data.orgSlug,
					input: creating
						? {
								file_id: fileId,
								write_id: write.id,
								name: isPage ? name.trim() || 'Untitled' : name,
								media_type: mediaType,
								parent_id: parentId,
								content,
							}
						: {
								file_id: fileId,
								write_id: write.id,
								base_revision_id: revisionId!,
								...(binary && historical
									? { restore_revision_id: historical.id }
									: {}),
								content,
							},
				},
			})
			if (result.ok) {
				setSaved(binary ? '' : content)
				setDraft((current) =>
					binary ? '' : current === draft ? content : current,
				)
				setBase(result.file.headVersion ?? result.file.revisionId)
				setConflict(null)
				setHistorical(null)
				setPendingWrite(null)
				setMessage('')
				if (creating) {
					setName(result.file.name)
					setCreating(false)
					await invalidateBeforeNavigation()
					await router.navigate({
						href: `/@${data.orgSlug}/-/files?file=${fileId}`,
						ignoreBlocker: true,
					})
				} else await refresh()
				return true
			} else if (result.code === 'revision_conflict') {
				setConflict({
					content: result.current,
					revisionId: result.current_revision_id,
				})
				setPendingWrite(null)
			} else setMessage(result.message)
		} catch {
			setMessage('Could not save. Your draft is still here, try again.')
		} finally {
			setBusy(false)
			savingLock.current = false
			setSaving(false)
		}
	}
	const autoSave =
		!collaboration &&
		isPage &&
		editable &&
		!historical &&
		!conflict &&
		(!creating || !!name.trim() || draft !== initialDraft)
	const saveLatest = useEffectEvent(() => {
		void save()
	})
	useResourceLifetime(() => {
		if (!autoSave || !dirty || busy || message) return () => {}
		const timer = window.setTimeout(saveLatest, 900)
		return () => window.clearTimeout(timer)
		// oxlint-disable-next-line react/exhaustive-deps -- each edit restarts the autosave delay
	}, [autoSave, dirty, draft, name, busy, message, base])

	const renameToPendingTitle = useEffectEvent(
		async (title: NonNullable<typeof pendingTitle>) => {
			if (!selected) return
			setPendingTitle(null)
			if (await manage(selected.file, 'rename', { name: title.value.trim() })) {
				setTitleDraft((current) => (current === title ? null : current))
			}
		},
	)
	useExternalInstanceSync(() => {
		if (!pendingTitle || busy) return
		void renameToPendingTitle(pendingTitle)
	}, [pendingTitle, busy])

	async function deleteForever(item: FileMetadata) {
		if (busy) return false
		setBusy(true)
		setMessage('')
		try {
			const result = await deleteTrashedFile({
				data: {
					orgSlug: data.orgSlug,
					fileId: item.id,
					version: item.metadataVersion ?? 0,
				},
			})
			if (!result.ok) return result.message
			await refresh()
			toast.success(`Deleted “${item.name}” permanently.`)
			return true
		} catch {
			return 'Could not verify the deletion. Refresh Trash to check.'
		} finally {
			setBusy(false)
		}
	}

	async function manage(
		item: FileMetadata,
		action: 'rename' | 'move' | 'trash' | 'restore',
		changes: { name?: string; parent_id?: string | null } = {},
	) {
		if (busy) return
		setBusy(true)
		setMessage('')
		const key = JSON.stringify([
			item.id,
			action,
			item.metadataVersion ?? 0,
			changes,
		])
		if (pendingManage.current?.key !== key)
			pendingManage.current = { key, id: crypto.randomUUID() }
		try {
			const result = await manageWorkspaceFile({
				data: {
					orgSlug: data.orgSlug,
					input: {
						file_id: item.id,
						operation_id: pendingManage.current.id,
						expected_version: item.metadataVersion ?? 0,
						action,
						...changes,
					},
				},
			})
			if (!result.ok) {
				setMessage(result.message)
				return
			}
			pendingManage.current = null
			setContextAction(null)
			if (action === 'trash') {
				const filesHref = `/@${data.orgSlug}/-/files`
				toast.success(`Moved “${item.name}” to trash.`, {
					action: {
						label: 'View trash',
						onClick: () =>
							void router.navigate({ href: `${filesHref}?trash=1` }),
					},
				})
				// Stay in the folder; the selection moves to a neighbour.
				const next = selectionAfterTrash(data.files, item.id)
				if (selected && isDescendant(data.files, selected.file.id, item.id)) {
					const search = new URLSearchParams()
					if (item.parentId) search.set('file', item.parentId)
					if (next && next !== item.parentId) search.set('active', next)
					await invalidateBeforeNavigation()
					await router.navigate({
						href: search.size ? `${filesHref}?${search}` : filesHref,
						ignoreBlocker: true,
					})
				} else {
					if (finderActive && isDescendant(data.files, finderActive, item.id))
						onFinderSelectionChange?.(next)
					await refresh()
					// The row that opened the dialog is gone, so focus its neighbour
					// once the dialog has closed.
					window.setTimeout(() => {
						const focused = document.activeElement
						if (!next || (focused && focused !== document.body)) return
						fileSurface.current
							?.querySelector<HTMLElement>(
								`[data-browser-item="${CSS.escape(next)}"]`,
							)
							?.focus({ preventScroll: true })
					}, 50)
				}
			} else await refresh()
			return true
		} catch {
			setMessage('Could not update this item. Try again.')
		} finally {
			setBusy(false)
		}
	}

	function enqueueUploads(
		files: Array<File>,
		target?: FileMetadata,
		explicit?: { id: string | undefined },
	) {
		const destinationId = explicit
			? explicit.id
			: target
				? isWorkspaceContainer(target.mediaType)
					? target.id
					: target.parentId
				: browseDestination !== null
					? browseDestination
					: selected && isWorkspaceContainer(selected.file.mediaType)
						? selected.file.id
						: (parentId ?? selected?.file.parentId)
		const container = destinationId
			? data.files.find((file) => file.id === destinationId)
			: undefined

		if (!data.writes_enabled || !canCreateIn(destinationId)) {
			setMessage('You do not have permission to upload here.')
			return
		}
		if (creating) {
			setMessage('Create this page or folder before adding files.')
			return
		}
		uploads.enqueue(files, {
			canManageStorage: data.canManageStorage,
			actorKey,
			org: data.orgSlug,
			parentId: destinationId,
			destination:
				container?.name ??
				data.files.find((file) => file.id === destinationId)?.name ??
				'Workspace',
			embed: container?.mediaType === workspacePageMediaType,
		})
	}
	function resolveDrop(target: Element) {
		return workspaceUploadTarget(
			target,
			data.files,
			browseDestination !== null
				? browseDestination
				: selected && isWorkspaceContainer(selected.file.mediaType)
					? selected.file.id
					: (parentId ?? selected?.file.parentId),
		)
	}
	const activeDropZone = useRef<HTMLElement | null>(null)
	function markDropZone(zone: HTMLElement | null) {
		if (activeDropZone.current === zone) return
		activeDropZone.current?.removeAttribute('data-upload-over')
		zone?.setAttribute('data-upload-over', '')
		activeDropZone.current = zone
	}
	useResourceLifetime(
		() => () => activeDropZone.current?.removeAttribute('data-upload-over'),
		[],
	)

	async function upload(file: File, replace = false) {
		if (!replace) {
			enqueueUploads([file])
			return
		}
		setBusy(true)
		try {
			if (file.size > textFileByteLimit && base) {
				const uploaded = await uploadManagedFile(
					data.orgSlug,
					{
						fileId,
						writeId: crypto.randomUUID(),
						bytes: file.size,
						target: { kind: 'replace', baseRevisionId: base },
					},
					file,
					() => {},
				)
				if (uploaded) {
					setBase(uploaded.revisionId)
					setHistorical(null)
					setMessage('')
					await refresh()
					return
				}
			}
			await save(bytesToBase64(new Uint8Array(await file.arrayBuffer())))
		} catch (error) {
			setMessage(
				error instanceof UploadError
					? error.message
					: 'Could not replace file. Try again.',
			)
		} finally {
			setBusy(false)
			if (replacementInput.current) replacementInput.current.value = ''
		}
	}
	const embedCompletedUploads = useEffectEvent(() => {
		if (!selected || !isPage || !editable || historical) return
		const completed = uploads.jobs.filter(
			(job) =>
				job.actorKey === actorKey &&
				job.org === data.orgSlug &&
				job.parentId === selected.file.id &&
				job.embed &&
				job.status === 'complete' &&
				data.files.some((file) => file.id === job.id),
		)
		if (!completed.length) return
		setDraft((value) => {
			const blocks = readWorkspacePage(value)?.blocks
			if (!blocks) return value
			const missing = completed.filter(
				(job) =>
					!blocks.some(
						(block) => block.kind === 'file' && block.fileId === job.id,
					),
			)
			if (blocks.length + missing.length > 250) return value
			return writeWorkspacePage([
				...blocks,
				...missing.map((job) => ({
					id: crypto.randomUUID(),
					kind: 'file' as const,
					fileId: job.id,
				})),
			])
		})
		uploads.consumeEmbeds(completed.map((job) => job.id))
	})
	useExternalInstanceSync(() => {
		embedCompletedUploads()
		// oxlint-disable-next-line react/exhaustive-deps -- new uploads or page state can complete an embed
	}, [
		uploads.jobs,
		actorKey,
		data.files,
		selected?.file.id,
		isPage,
		editable,
		historical,
	])

	// These conversions only run from browser actions. Even lazy imports count
	// toward the Worker's server bundle unless Vite can drop them during SSR.
	function exportMarkdown(file: { name: string; content: string }) {
		if (import.meta.env.SSR) return
		try {
			const markdown = workspacePageMarkdown(
				file.name,
				file.content,
				data.files.map((item) => ({
					id: item.id,
					name: item.name,
					href: new URL(fileHref(item.id), window.location.origin).href,
				})),
			)
			const url = URL.createObjectURL(
				new Blob([markdown], { type: 'text/markdown;charset=utf-8' }),
			)
			const link = document.createElement('a')
			link.href = url
			link.download = file.name.replace(/\.md$/i, '') + '.md'
			link.click()
			URL.revokeObjectURL(url)
		} catch {
			setMessage('Could not export this page. Try again.')
		}
	}

	async function exportWord(file: { name: string; content: string }) {
		if (import.meta.env.SSR) return
		try {
			const { exportPageWord } = await import('./page-word-export.ts')
			const documentBlob = await exportPageWord(
				file.name,
				file.content,
				data.files.map((item) => ({
					id: item.id,
					name: item.name,
					href: new URL(fileHref(item.id), window.location.origin).href,
					imageUrl: /^image\/(png|jpeg)$/.test(item.mediaType)
						? fileAssetUrl(data.orgSlug, item.id, item.revisionId)
						: undefined,
				})),
			)
			const url = URL.createObjectURL(documentBlob)
			const link = document.createElement('a')
			link.href = url
			link.download = file.name.replace(/\.docx$/i, '') + '.docx'
			link.click()
			URL.revokeObjectURL(url)
		} catch {
			setMessage('Could not download this page as a Word document.')
		}
	}

	function printPage(file: { name: string; content: string }) {
		if (import.meta.env.SSR) return
		try {
			setPrintSource(
				workspacePagePrintDocument(
					file.name,
					file.content,
					data.files.map((item) => ({
						id: item.id,
						name: item.name,
						href: new URL(fileHref(item.id), window.location.origin).href,
						imageUrl: /^image\/(png|jpeg|gif|webp|avif|bmp)$/.test(
							item.mediaType,
						)
							? new URL(
									fileAssetUrl(data.orgSlug, item.id, item.revisionId),
									window.location.origin,
								).href
							: undefined,
					})),
				),
			)
		} catch {
			setMessage('Could not open this page for printing.')
		}
	}

	function download() {
		if (binary) {
			const anchor = document.createElement('a')
			anchor.href = fileAssetUrl(
				data.orgSlug,
				fileId,
				historical?.id ?? base,
				true,
			)
			anchor.click()
			return
		}

		const url = URL.createObjectURL(
			new Blob([historical?.content ?? draft], {
				type: selected?.file.mediaType ?? mediaType,
			}),
		)
		const anchor = document.createElement('a')
		anchor.href = url
		anchor.download = isPage
			? `${selected?.file.name ?? name}.json`
			: (selected?.file.name ?? name)
		anchor.click()
		URL.revokeObjectURL(url)
	}
	const currentType = selected?.file.mediaType ?? mediaType
	const fullHtmlPreview =
		currentType === 'text/html' && !binary && Boolean(preview || historical)
	const nativeKind = fileViewerKind(selected?.file.name ?? name, currentType)
	const showFileViewer =
		!!nativeKind &&
		((currentType !== 'image/svg+xml' && nativeKind !== 'json') ||
			preview ||
			!!historical)
	const fullMediaPreview =
		fullHtmlPreview ||
		binary ||
		showFileViewer ||
		currentType === workspacePresentationMediaType ||
		currentType === workspaceWorkbookMediaType
	// A source editor or a CSV table takes the height of the pane and scrolls
	// inside it, so the pane itself has nothing to scroll.
	const fillTextPane =
		!!collaboration &&
		!!selected &&
		!isDirectory &&
		!isPage &&
		!creating &&
		!fullMediaPreview &&
		(!preview || currentType === 'text/csv')
	const fileHref = (id: string) => `/@${data.orgSlug}/-/files?file=${id}`
	const canDuplicatePage = (item: {
		mediaType: string
		parentId?: string | null
	}) =>
		item.mediaType === workspacePageMediaType &&
		data.writes_enabled &&
		canCreateIn(item.parentId ?? undefined)

	async function duplicatePage(
		item: {
			id: string
			name: string
			mediaType: string
			parentId?: string | null
		},
		revisionId?: string,
		destination = {
			name: item.name.slice(0, 195).trimEnd() + ' copy',
			parentId: item.parentId ?? undefined,
		},
	) {
		if (
			item.mediaType !== workspacePageMediaType ||
			!data.writes_enabled ||
			!canCreateIn(destination.parentId) ||
			savingLock.current ||
			busy ||
			dirty
		)
			return false
		savingLock.current = true
		setBusy(true)
		setMessage('')
		try {
			const { file } = await readFileRevision({
				data: { orgSlug: data.orgSlug, fileId: item.id, revisionId },
			})
			if (!readWorkspacePage(file.content))
				throw new Error('Could not read the Page content.')
			const result = await saveFile({
				data: {
					orgSlug: data.orgSlug,
					input: {
						file_id: crypto.randomUUID(),
						write_id: crypto.randomUUID(),
						name: destination.name,
						parent_id: destination.parentId,
						media_type: workspacePageMediaType,
						content: file.content,
					},
				},
			})
			if (!result.ok) throw new Error('Could not duplicate this Page.')
			await invalidateBeforeNavigation()
			await router.navigate({ href: fileHref(result.file.id) })
			return true
		} catch (error) {
			setMessage(
				error instanceof Error
					? error.message
					: 'Could not duplicate this Page.',
			)
			return false
		} finally {
			savingLock.current = false
			setBusy(false)
		}
	}
	const openPageTemplate =
		hasPageTemplates && !dirty && !busy
			? (parentId?: string) => {
					setMessage('')
					setTemplateDestination({ parentId })
				}
			: undefined

	const isMarkdown = (item: { name: string; mediaType: string }) =>
		item.mediaType === 'text/markdown' ||
		item.mediaType === 'text/x-markdown' ||
		(item.mediaType === 'text/plain' && /\.(md|markdown)$/i.test(item.name))

	const canImportAsPage = (item: {
		name: string
		mediaType: string
		parentId?: string | null
	}) =>
		data.writes_enabled &&
		canCreateIn(item.parentId ?? undefined) &&
		(isMarkdown(item) || fileViewerKind(item.name, item.mediaType) === 'docx')

	async function importAsPage(
		item: {
			id: string
			name: string
			mediaType: string
			parentId?: string | null
			revisionId?: string | null
		},
		revisionId = item.revisionId,
	) {
		if (import.meta.env.SSR || savingLock.current || busy || dirty) return
		savingLock.current = true
		setBusy(true)
		setMessage('')
		try {
			const response = await fetch(
				fileAssetUrl(data.orgSlug, item.id, revisionId),
			)
			if (!response.ok) throw new Error('Could not read the file.')
			const imported = isMarkdown(item)
				? {
						content: (
							await import('../../universal/page-markdown-import.ts')
						).importMarkdownPage(await response.text()),
						title: undefined,
						blocks: [],
						pictures: [],
						skippedPictures: false,
						trackedChanges: false,
					}
				: await (
						await import('./page-word-import.ts')
					).importWordPage(await response.arrayBuffer())
			const {
				title,
				content,
				blocks,
				pictures,
				skippedPictures,
				trackedChanges,
			} = imported
			const initialContent = pictures.length
				? writeWorkspacePage(blocks.filter((block) => block.kind !== 'file'))
				: content
			const id = crypto.randomUUID()
			const result = await saveFile({
				data: {
					orgSlug: data.orgSlug,
					input: {
						file_id: id,
						write_id: crypto.randomUUID(),
						media_type: workspacePageMediaType,
						name: (
							title ||
							item.name.replace(/\.(docx|md|markdown)$/i, '').trim() ||
							'Untitled page'
						)
							.slice(0, 200)
							.trim(),
						parent_id: item.parentId ?? undefined,
						content: initialContent,
					},
				},
			})
			if (!result.ok) throw new Error('Could not create the Page.')
			const uploaded = new Set<string>()
			for (const picture of pictures) {
				try {
					const asset = await saveFile({
						data: {
							orgSlug: data.orgSlug,
							input: {
								file_id: picture.id,
								write_id: crypto.randomUUID(),
								parent_id: id,
								name: picture.name,
								media_type: picture.mediaType,
								encoding: 'base64',
								content: bytesToBase64(picture.bytes),
							},
						},
					})
					if (asset.ok) uploaded.add(picture.id)
				} catch {
					// A failed asset should not leave a broken embed in the Page.
				}
			}
			let note = ''
			if (uploaded.size) {
				try {
					const linked = await saveFile({
						data: {
							orgSlug: data.orgSlug,
							input: {
								file_id: id,
								write_id: crypto.randomUUID(),
								base_revision_id: (result.file.headVersion ??
									result.file.revisionId)!,
								content: writeWorkspacePage(
									blocks.filter(
										(block) =>
											block.kind !== 'file' || uploaded.has(block.fileId),
									),
								),
							},
						},
					})
					if (!linked.ok) throw new Error('The Page changed.')
				} catch {
					note =
						'The pictures were saved under the Page. Add them as blocks to show them in the document.'
				}
			}
			if (!note && (skippedPictures || uploaded.size !== pictures.length))
				note =
					'Some pictures could not be imported. You can still find them in the original Word file.'
			if (trackedChanges)
				note = [
					note,
					'Tracked changes were applied in the Page. The original Word file keeps the review history.',
				]
					.filter(Boolean)
					.join(' ')

			await invalidateBeforeNavigation()
			await router.navigate({ href: fileHref(result.file.id) })
			if (note) toast.info(note)
		} catch (error) {
			setMessage(
				error instanceof Error
					? error.message
					: 'Could not import the file as a Page.',
			)
		} finally {
			savingLock.current = false
			setBusy(false)
		}
	}

	const canImportPowerPoint = (item: {
		name: string
		mediaType: string
		parentId?: string | null
	}) =>
		data.writes_enabled &&
		canCreateIn(item.parentId ?? undefined) &&
		fileViewerKind(item.name, item.mediaType) === 'pptx'
	const importPowerPoint = async (
		item: { id: string; name: string; parentId?: string | null },
		revisionId?: string,
	) => {
		setBusy(true)
		setMessage('')
		try {
			const result = await importWorkspacePowerPoint({
				data: {
					orgSlug: data.orgSlug,
					input: {
						source_file_id: item.id,
						source_revision_id: revisionId,
						file_id: crypto.randomUUID(),
						write_id: crypto.randomUUID(),
						name: item.name.replace(/\.pptx$/i, '').trim() || 'Presentation',
						parent_id: item.parentId ?? undefined,
						timeline_asset: {
							file_id: crypto.randomUUID(),
							write_id: crypto.randomUUID(),
						},
					},
				},
			})
			if (!result.ok)
				throw new Error('The presentation changed during import. Try again.')
			await invalidateBeforeNavigation()
			await router.navigate({ href: fileHref(result.file.id) })
		} catch (error) {
			setMessage(
				error instanceof Error
					? error.message
					: 'Could not import the PowerPoint file.',
			)
		} finally {
			setBusy(false)
		}
	}

	const assetFiles = data.files.filter(
		(file) => file.mediaType !== workspaceDirectoryMediaType,
	)
	function renderEmbed(
		id: string,
		reference?: PageFileReference,
		connecting = false,
	) {
		const metadata = assetFiles.find((file) => file.id === id)
		if (!metadata)
			return <span css={{ color: colors.textMuted }}>File unavailable</span>
		return (
			<FileEmbed
				orgSlug={data.orgSlug}
				metadata={metadata}
				files={data.files}
				initial={data.embeds.find((file) => file.id === id)}
				href={fileHref(id)}
				reference={reference}
				connecting={connecting}
				canEditSource={metadata.access.write && data.writes_enabled}
			/>
		)
	}
	function contextActions(target: Element): Array<ContextAction> | undefined {
		// A file kept on screen while the next one loads is not the selected
		// file, so no action here would mean what the reader sees.
		if (target.closest('[data-stale-preview]')) return
		if (target.closest('[data-package-item]')) return
		if (target.closest('[data-system-directory]'))
			return [
				{
					id: 'details',
					label: 'Details',
					run: () => {
						void router.navigate({ href: packagesDirectoryHref(data.orgSlug) })
					},
				},
				{
					id: 'copy-link',
					label: 'Copy link',
					run: async () => {
						try {
							await navigator.clipboard.writeText(
								new URL(
									packagesDirectoryHref(data.orgSlug),
									window.location.origin,
								).href,
							)
						} catch {
							setMessage('Could not copy the link. Try again.')
						}
					},
				},
			]
		if (showPackages) return
		const id = target.closest<HTMLElement>('[data-workspace-item]')?.dataset
			.workspaceItem
		const item = [...data.files, ...data.trashed].find((file) => file.id === id)
		const locked = busy || dirty
		if (!item) {
			if (
				!target.closest('[data-workspace-background]') ||
				!canCreateIn(explorerCreationParent) ||
				!data.writes_enabled
			)
				return
			const parent = explorerCreationParent
				? `&parent=${explorerCreationParent}`
				: ''
			return [
				{
					id: 'new-page',
					label: 'New page',
					run: () => {
						void router.navigate({
							href: `/@${data.orgSlug}/-/files?new=page${parent}`,
						})
					},
				},
				{
					id: 'new-workbook',
					label: 'New workbook',
					disabled: locked,
					run: async () => {
						await createOfficeFile(
							'workbook',
							explorerCreationParent ?? undefined,
						)
					},
				},
				{
					id: 'new-presentation',
					label: 'New presentation',
					disabled: locked,
					run: async () => {
						await createOfficeFile(
							'presentation',
							explorerCreationParent ?? undefined,
						)
					},
				},
				{
					id: 'new-folder',
					label: 'New folder',
					run: () => {
						void router.navigate({
							href: `/@${data.orgSlug}/-/files?new=folder${parent}`,
						})
					},
				},
				{
					id: 'upload',
					label: 'Upload file',
					disabled: locked,
					run: () => uploadInput.current?.click(),
				},
			]
		}
		if (item.trashedAt)
			return item.access.delete
				? [
						{
							id: 'restore',
							label: 'Restore',
							disabled: locked,
							run: async () => {
								await manage(item, 'restore')
							},
						},
					]
				: undefined
		const actions: Array<ContextAction> = [
			{
				id: 'open',
				label:
					item.mediaType === workspaceDirectoryMediaType ? 'Details' : 'Open',
				run: () => {
					void router.navigate({ href: fileHref(item.id) })
				},
			},
			{
				id: 'copy-link',
				label: 'Copy link',
				run: async () => {
					try {
						await navigator.clipboard.writeText(
							new URL(fileHref(item.id), window.location.origin).href,
						)
					} catch {
						setMessage(
							'Could not copy the link. Open the item to copy its address.',
						)
					}
				},
			},
		]
		if (canImportAsPage(item))
			actions.push({
				id: 'import-page',
				label: 'Import as Page',
				disabled: locked,
				run: () => importAsPage(item),
			})

		if (canImportPowerPoint(item))
			actions.push({
				id: 'import-powerpoint',
				label: 'Import as presentation',
				disabled: locked,
				run: () => importPowerPoint(item),
			})
		if (canDuplicatePage(item))
			actions.push({
				id: 'duplicate-page',
				label: 'Duplicate page content',
				disabled: locked || dirty,
				run: async () => {
					await duplicatePage(item)
				},
			})
		if (item.mediaType === workspacePageMediaType)
			actions.push({
				id: 'export-markdown',
				label: 'Export Markdown',
				disabled: busy,
				run: async () => {
					try {
						const { file } = await readFileRevision({
							data: { orgSlug: data.orgSlug, fileId: item.id },
						})
						exportMarkdown(file)
					} catch {
						setMessage('Could not export this page. Try again.')
					}
				},
			})
		if (item.mediaType === workspacePageMediaType)
			actions.push({
				id: 'export-word',
				label: 'Download Word document',
				disabled: busy,
				run: async () => {
					try {
						const { file } = await readFileRevision({
							data: { orgSlug: data.orgSlug, fileId: item.id },
						})
						await exportWord(file)
					} catch {
						setMessage('Could not download this page as a Word document.')
					}
				},
			})

		if (item.mediaType === workspacePageMediaType)
			actions.push({
				id: 'print-page',
				label: 'Print page',
				disabled: busy,
				run: async () => {
					try {
						const { file } = await readFileRevision({
							data: { orgSlug: data.orgSlug, fileId: item.id },
						})
						printPage(file)
					} catch {
						setMessage('Could not open this page for printing.')
					}
				},
			})
		if (item.access.write && data.writes_enabled)
			actions.push(
				{
					id: 'rename',
					label: 'Rename',
					disabled: locked,
					run: () => setContextAction({ item, action: 'rename' }),
				},
				{
					id: 'move',
					label: 'Move to…',
					disabled: locked,
					run: () => setContextAction({ item, action: 'move' }),
				},
			)
		actions.push({
			id: 'details',
			label: 'Details & permissions',
			disabled: busy,
			run: () => setContextAction({ item, action: 'details' }),
		})
		if (
			isWorkspaceContainer(item.mediaType) &&
			item.access.write &&
			data.writes_enabled
		)
			actions.push(
				{
					id: 'new-page',
					label: 'New page inside',
					run: () => {
						void router.navigate({
							href: `/@${data.orgSlug}/-/files?new=page&parent=${item.id}`,
						})
					},
				},
				{
					id: 'new-workbook',
					label: 'New workbook',
					disabled: locked,
					run: async () => {
						await createOfficeFile('workbook', item.id)
					},
				},
				{
					id: 'new-presentation',
					label: 'New presentation',
					disabled: locked,
					run: async () => {
						await createOfficeFile('presentation', item.id)
					},
				},
				{
					id: 'new-folder',
					label: 'New folder inside',
					run: () => {
						void router.navigate({
							href: `/@${data.orgSlug}/-/files?new=folder&parent=${item.id}`,
						})
					},
				},
			)
		if (!isWorkspaceContainer(item.mediaType))
			actions.push({
				id: 'download',
				label: 'Download',
				disabled: busy,
				run: () => {
					const link = document.createElement('a')
					link.href = fileAssetUrl(data.orgSlug, item.id, item.revisionId, true)
					link.click()
				},
			})
		if (item.access.delete)
			actions.push({
				id: 'trash',
				label: 'Move to trash',
				danger: true,
				disabled: locked,
				run: () => setContextAction({ item, action: 'trash' }),
			})
		return actions
	}

	useHotkey(
		appHotkeys['editor.save'],
		() => {
			if (dirty && !busy) void save()
		},
		{ target: fileSurface, enabled: !!editable, ignoreInputs: false },
	)
	useHotkey(
		appHotkeys['files.parent'],
		(event) => {
			if (
				event.defaultPrevented ||
				event
					.composedPath()
					.some(
						(node) =>
							node instanceof Element &&
							node.matches(
								'[role=menu], [role=dialog], [role=listbox], [aria-haspopup=menu][aria-expanded=true], [role=combobox][aria-expanded=true], [popover]:popover-open',
							),
					)
			)
				return
			event.preventDefault()
			void router.navigate({
				href: `/@${data.orgSlug}/-/files?active=${selected!.file.id}`,
				resetScroll: false,
			})
		},
		{
			target: fileSurface,
			enabled:
				!embedded &&
				!!selected &&
				!isDirectory &&
				!creating &&
				!actionsOpen &&
				!contextAction,
			ignoreInputs: true,
			ignoreDefaultPrevented: true,
			preventDefault: false,
		},
	)

	const documentTitle =
		fullMediaPreview ||
		(embedded && !isPage) ||
		((currentType === 'text/markdown' || currentType === 'text/csv') &&
			(preview || historical)) ? null : (
			<h2
				css={{
					margin:
						isPage || currentType === 'text/markdown'
							? '20px auto 0'
							: '20px 0 0',
					maxWidth:
						isPage || currentType === 'text/markdown'
							? workspaceProse.width
							: undefined,
					overflowWrap: 'anywhere',
					flexBasis: '100%',
					fontSize: 'clamp(1.5rem, 3.3vw, 2.3rem)',
					lineHeight: 1.12,
					letterSpacing: '-0.04em',
					fontWeight: 720,
				}}
			>
				{isDirectory && (
					<span
						css={{
							display: 'inline-flex',
							marginInlineEnd: spacing.sm,
							verticalAlign: 'middle',
							'& svg': { width: 25, height: 25 },
						}}
					>
						<FileGlyph mediaType={workspaceDirectoryMediaType} />
					</span>
				)}
				{isPage && editable && !historical ? (
					<Input
						aria-label="Page title"
						placeholder="Untitled"
						value={
							creating
								? name
								: (titleDraft?.value ?? selected?.file.name ?? name)
						}
						maxLength={200}
						autoFocus={creating}
						onChange={(event) =>
							creating
								? setName(event.target.value)
								: setTitleDraft({ value: event.target.value })
						}
						onBlur={() => {
							if (creating || !selected || !titleDraft) return
							const title = titleDraft.value.trim()
							if (title && title !== selected.file.name)
								setPendingTitle(titleDraft)
							else setTitleDraft(null)
						}}
						onKeyDown={(event) => {
							if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
								event.preventDefault()
								event.currentTarget.blur()
								// Enter carries on into the page, as it does between
								// blocks, instead of leaving focus nowhere.
								fileSurface.current
									?.querySelector<HTMLElement>('.ProseMirror')
									?.focus()
							}
							if (event.key === 'Escape' && !creating) {
								setTitleDraft(null)
								event.preventDefault()
							}
						}}
						css={{
							width: '100%',
							padding: 0,
							margin: 0,
							border: 0,
							borderRadius: 0,
							outline: 'none',
							background: 'transparent',
							color: 'inherit',
							font: 'inherit',
							letterSpacing: 'inherit',
							lineHeight: 'inherit',
							'&::placeholder': { color: colors.textMuted },
						}}
					/>
				) : (
					selected?.file.name
				)}
			</h2>
		)

	return (
		<ContextMenuSurface resolve={contextActions}>
			<section
				data-workspace-files-content={!embedded || undefined}
				ref={fileSurface}
				onDragEnterCapture={(event) => {
					if (event.dataTransfer.types.includes('Files')) {
						event.preventDefault()
						dragDepth.current++
						setDropTarget('Workspace')
					}
				}}
				onDragOverCapture={(event) => {
					if (!event.dataTransfer.types.includes('Files')) return
					event.preventDefault()
					event.stopPropagation()
					const destination = resolveDrop(event.target as Element)
					const allowed =
						destination &&
						canCreateIn(destination.id) &&
						data.writes_enabled &&
						!creating &&
						!showPackages &&
						destination.writable
					event.dataTransfer.dropEffect = allowed ? 'copy' : 'none'
					markDropZone(allowed ? destination.zone : null)
					setDropTarget(allowed ? destination.name : '')
				}}
				onDragLeaveCapture={(event) => {
					if (
						event.dataTransfer.types.includes('Files') &&
						--dragDepth.current <= 0
					) {
						dragDepth.current = 0
						setDropTarget(null)
						markDropZone(null)
					}
				}}
				onDropCapture={(event) => {
					if (!event.dataTransfer.types.includes('Files')) return
					event.preventDefault()
					event.stopPropagation()
					dragDepth.current = 0
					setDropTarget(null)
					markDropZone(null)
					const destination = resolveDrop(event.target as Element)
					if (!destination || showPackages) return
					enqueueUploads(
						Array.from(event.dataTransfer.files),
						undefined,
						destination,
					)
				}}
				css={{
					'& [data-upload-over]': {
						outline: `2px solid ${colors.primary}`,
						outlineOffset: -2,
						backgroundColor: colors.primarySoftest,
					},
					width: '100%',
					minWidth: 0,
					minHeight: embedded
						? 0
						: 'calc(100dvh - var(--desktop-toolbar-height, 0px))',
					height: embedded ? '100%' : undefined,
					flex: embedded ? 1 : undefined,
					'@media (min-width: 961px)': {
						height: embedded
							? '100%'
							: 'calc(100dvh - var(--desktop-toolbar-height, 0px))',
					},
					display: 'flex',
					flexDirection: 'column',
				}}
			>
				<ShortcutContext id="files" />
				{dropTarget !== null && (
					<div
						role="status"
						css={{
							position: 'fixed',
							bottom: 'max(24px, env(safe-area-inset-bottom))',
							left: '50%',
							transform: 'translateX(-50%)',
							zIndex: 70,
							pointerEvents: 'none',
							maxWidth: 'calc(100vw - 32px)',
							boxSizing: 'border-box',
							border: `1px solid ${dropTarget ? colors.primary : colors.border}`,
							borderRadius: 8,
							padding: `${spacing.sm} ${spacing.md}`,
							display: 'flex',
							alignItems: 'center',
							gap: spacing.sm,
							background: colors.surface,
							color: dropTarget ? colors.text : colors.textMuted,
							boxShadow: '0 4px 16px #0002',
							fontSize: 13,
							fontWeight: 600,
							'& > svg': { flexShrink: 0 },
						}}
					>
						{dropTarget && <WorkspaceIcon name="upload" />}
						<span css={{ minWidth: 0, overflowWrap: 'anywhere' }}>
							{dropTarget ? `Upload to ${dropTarget}` : 'Cannot upload here'}
						</span>
					</div>
				)}
				<input
					ref={uploadInput}
					type="file"
					multiple
					aria-label="Upload file"
					hidden
					onChange={(event) => {
						const files = Array.from(event.target.files ?? [])
						if (files.length) enqueueUploads(files)
						event.target.value = ''
					}}
				/>
				{message && !selected && !creating && (
					<WorkspaceFileMessage
						message={message}
						onOpenStorage={openStorage}
						inset
					/>
				)}
				{hydrated &&
					(storageOpen || (storageReturn && data.canManageStorage)) && (
						<FileStorageSettings
							orgSlug={data.orgSlug}
							storageReturn={storageReturn}
							onClose={() => {
								setStorageOpen(false)
								if (storageReturn) onDismissStorageReturn?.()
							}}
						/>
					)}
				<WorkspaceExplorerLayout
					browsing={
						embedded ||
						(!creating &&
							((!selected && !showTrash && !data.unavailable) || isDirectory))
					}
					onVisibilityChange={setExplorerVisible}
					sidebar={
						<>
							<div
								css={{
									...row,
									justifyContent: 'space-between',
									marginBottom: spacing.sm,
									padding: '2px 1px',
								}}
							>
								<Button
									href={`/@${data.orgSlug}/-/files`}
									aria-label="Files"
									title="Open root finder"
									variant="secondary"
									size="lg"
									css={[
										button,
										iconButton,
										{
											display: 'inline-flex',
											alignItems: 'center',
											whiteSpace: 'nowrap',
											width: 'auto',
											gap: spacing.sm,
											paddingInline: spacing.sm,
											fontSize: 13,
											textDecoration: 'none',
										},
									]}
								>
									<FileGlyph mediaType={workspaceDirectoryMediaType} />
									Files
								</Button>
								{canCreateIn(explorerCreationParent) && (
									<WorkspaceCreateMenu
										triggerId="files-create-sidebar"
										canManageStorage={
											data.canManageStorage && data.collaborationEnabled
										}
										orgSlug={data.orgSlug}
										parentId={explorerCreationParent}
										onCreatePageFromTemplate={
											openPageTemplate &&
											(() => openPageTemplate(explorerCreationParent))
										}
										onCreateOfficeFile={(kind) =>
											void createOfficeFile(kind, explorerCreationParent)
										}
										canCreate={data.writes_enabled && !busy}
										onUpload={() => uploadInput.current?.click()}
									/>
								)}
							</div>
							<div
								css={{
									position: 'relative',
									color: colors.textMuted,
									'& > svg': {
										position: 'absolute',
										left: 7,
										top: 6,
										pointerEvents: 'none',
										width: 14,
										height: 14,
									},
								}}
							>
								{renderIcon('search', { size: '16px' })}
								<Input
									ref={explorerSearch}
									role="searchbox"
									inputMode="search"
									css={{
										minHeight: 28,
										fontSize: typography.fontSize.xs,
										// Both sides clear a 14px icon: search at the start, clear at the end.
										padding: `${spacing.xs} ${spacing.xl}`,
										borderColor: 'transparent',
										background: hover,
									}}
									aria-label="Find pages and files"
									placeholder="Search"
									value={search}
									onChange={(event) => setSearch(event.target.value)}
								/>
								{search && (
									<Button
										type="button"
										aria-label="Clear file search"
										title="Clear file search"
										variant="secondary"
										size="lg"
										css={[
											button,
											{
												position: 'absolute',
												insetInlineEnd: 3,
												top: 2,
												padding: 0,
												minHeight: 24,
												width: 24,
												display: 'grid',
												placeItems: 'center',
											},
										]}
										onClick={() => {
											setSearch('')
											explorerSearch.current?.focus()
										}}
									>
										{renderIcon('close', { size: '14px' })}
									</Button>
								)}
							</div>
							<div css={{ minHeight: 0, flex: 1, overflowY: 'auto' }}>
								<nav
									aria-label="Pages and files"
									data-upload-directory=""
									ref={explorer}
									css={{ display: 'grid', gap: 2, marginTop: spacing.sm }}
								>
									<div
										data-system-directory="packages"
										css={{
											display: packagesRowVisible ? 'flex' : 'none',
											alignItems: 'center',
											borderRadius: 5,
											background: showPackages ? hover : 'transparent',
											'&:hover': { background: hover },
										}}
									>
										<Button
											variant="secondary"
											size="lg"
											css={[
												button,
												iconButton,
												{ width: treeChevronSlot, flexShrink: 0 },
											]}
											aria-label={`${packagesExpanded ? 'Collapse' : 'Expand'} Apps & Packages`}
											aria-expanded={packagesExpanded}
											onClick={() => setPackagesExpanded(!packagesExpanded)}
										>
											{renderIcon(
												packagesExpanded ? 'chevron-down' : 'chevron-right',
												{
													size: '16px',
												},
											)}
										</Button>
										<SiteLink
											href={packagesDirectoryHref(data.orgSlug)}
											aria-current={showPackages ? 'page' : undefined}
											aria-expanded={packagesExpanded}
											title="Permanent directory"
											onClick={(event) => {
												if (
													event.detail === 0 ||
													event.metaKey ||
													event.ctrlKey ||
													event.shiftKey ||
													event.altKey
												)
													return
												event.preventDefault()
												if (event.detail === 1)
													setPackagesExpanded(!packagesExpanded)
											}}
											onKeyDown={(event) => {
												if (event.key === ' ') {
													event.preventDefault()
													setPackagesExpanded(!packagesExpanded)
												}
											}}
											css={{
												display: 'flex',
												alignItems: 'center',
												gap: spacing.sm,
												flex: 1,
												padding: `${spacing.xs} ${spacing.xs} ${spacing.xs} 0`,
												fontSize: 12,
												color: colors.text,
												textDecoration: 'none',
												fontWeight: showPackages ? 650 : 450,
											}}
										>
											<FileGlyph mediaType={workspaceDirectoryMediaType} />
											Apps &amp; Packages
										</SiteLink>
									</div>
									{packagesListed && (
										<WorkspacePackages
											orgSlug={data.orgSlug}
											query={packageDirectory}
											search={search}
											activeRepo={repo}
										/>
									)}
									<FilesExplorerRows
										rows={explorerRows}
										fileCount={data.files.length}
										hasMore={!!data.nextCursor}
										currentId={selected?.file.id}
										renderRow={({ file, depth, hasChildren, location }) => (
											<div
												key={file.id}
												data-workspace-item={file.id}
												css={{
													display: 'flex',
													height: 28,
													minHeight: 28,
													boxSizing: 'border-box',
													alignItems: 'center',
													minWidth: 0,
													paddingInlineStart: depth * 12,
													borderRadius: 5,
													background:
														file.id === selected?.file.id
															? hover
															: 'transparent',
													'&:hover': { background: hover },
												}}
											>
												{hasChildren ? (
													<Button
														variant="secondary"
														size="lg"
														css={[
															button,
															iconButton,
															{ width: treeChevronSlot, flexShrink: 0 },
														]}
														aria-label={`${collapsed.has(file.id) ? 'Expand' : 'Collapse'} ${file.name}`}
														aria-expanded={!collapsed.has(file.id)}
														onClick={() => onToggleBranch(file.id)}
													>
														{renderIcon(
															collapsed.has(file.id)
																? 'chevron-right'
																: 'chevron-down',
															{ size: '16px' },
														)}
													</Button>
												) : (
													<span
														css={{ width: treeChevronSlot, flexShrink: 0 }}
													/>
												)}
												<SiteLink
													href={fileHref(file.id)}
													aria-expanded={
														file.mediaType === workspaceDirectoryMediaType &&
														hasChildren
															? !collapsed.has(file.id)
															: undefined
													}
													onClick={(event) => {
														if (
															file.mediaType !== workspaceDirectoryMediaType ||
															event.detail === 0 ||
															event.metaKey ||
															event.ctrlKey ||
															event.shiftKey ||
															event.altKey
														)
															return
														event.preventDefault()
														if (event.detail === 1) onToggleBranch(file.id)
													}}
													onKeyDown={(event) => {
														if (
															file.mediaType === workspaceDirectoryMediaType &&
															event.key === ' '
														) {
															event.preventDefault()
															onToggleBranch(file.id)
														}
													}}
													aria-current={
														file.id === selected?.file.id ? 'page' : undefined
													}
													css={{
														display: 'flex',
														alignItems: 'center',
														gap: spacing.sm,
														minWidth: 0,
														padding: `${spacing.xs} ${spacing.xs} ${spacing.xs} 0`,
														flex: 1,
														borderRadius: 5,
														fontSize: typography.fontSize.xs,
														lineHeight: 1.4,
														color: colors.text,

														fontWeight:
															file.id === selected?.file.id ? 650 : 450,
														textDecoration: 'none',
														'& svg': { flexShrink: 0, color: colors.textMuted },
													}}
												>
													<FileGlyph
														mediaType={file.mediaType}
														name={file.name}
													/>
													<span
														title={file.name}
														css={{
															overflow: 'hidden',
															textOverflow: 'ellipsis',
															whiteSpace: 'nowrap',
														}}
													>
														{file.name}
													</span>
													{location && (
														<span
															title={`In ${location}`}
															css={{
																marginInlineStart: 'auto',
																flexShrink: 0,
																maxWidth: '40%',
																overflow: 'hidden',
																textOverflow: 'ellipsis',
																whiteSpace: 'nowrap',
																color: colors.textMuted,
																fontWeight: 450,
															}}
														>
															{location}
														</span>
													)}
												</SiteLink>
												{isWorkspaceContainer(file.mediaType) &&
													data.can_create &&
													data.writes_enabled &&
													file.access.write && (
														<Button
															variant="secondary"
															size="lg"
															css={[
																button,
																iconButton,
																{
																	flexShrink: 0,
																	// Takes no room until it shows, so a long folder
																	// name runs as far as a file name does.
																	'div:not(:hover) > &:not(:focus-visible)': {
																		width: 0,
																		minWidth: 0,
																		overflow: 'hidden',
																		opacity: 0,
																	},
																},
															]}
															aria-label={`New subpage in ${file.name}`}
															title="New subpage"
															href={`/@${data.orgSlug}/-/files?new=page&parent=${file.id}`}
														>
															{renderIcon('plus', { size: '16px' })}
														</Button>
													)}
											</div>
										)}
									/>
									{moreFiles}
									{explorerRows.length === 0 &&
										!packagesListed &&
										!catalog.loading && (
											<WorkspaceFileStatus
												message={
													search.trim() ? 'No matching files.' : 'No files yet.'
												}
											/>
										)}
								</nav>
								<Button
									href={`/@${data.orgSlug}/-/files?trash=1`}
									aria-current={showTrash ? 'page' : undefined}
									variant="secondary"
									size="lg"
									css={[
										button,
										{
											display: 'flex',
											alignItems: 'center',
											justifyContent: 'flex-start',
											paddingInlineStart: treeChevronSlot,
											gap: spacing.sm,
											textDecoration: 'none',
											marginTop: spacing.md,
											background: showTrash ? hover : 'transparent',
										},
									]}
								>
									<svg
										aria-hidden="true"
										width="15"
										height="15"
										viewBox="0 0 16 16"
										fill="none"
										stroke="currentColor"
										strokeWidth="1.2"
									>
										<path d="M2 4h12M6 2h4M4 4l.5 10h7L12 4M6.5 6v5.5M9.5 6v5.5" />
									</svg>
									Trash
								</Button>
							</div>
						</>
					}
				>
					{(explorerToggle) => (
						<section
							aria-label={
								embedded
									? `${selected?.file.name ?? 'File'} content`
									: 'Document'
							}
							data-workspace-item={
								selected && !isDirectory ? selected.file.id : undefined
							}
							data-workspace-background=""
							data-workspace-media={fullMediaPreview || undefined}
							css={{
								minWidth: 0,
								minHeight: 0,
								display:
									fillTextPane || (!creating && (!selected || isDirectory))
										? 'flex'
										: undefined,
								flexDirection: 'column',
								overflow: 'auto',
								background: embedded ? colors.background : undefined,
								'--workspace-panel-gutter': fullMediaPreview
									? '12px'
									: 'clamp(18px, 3vw, 32px)',
								'--workspace-panel-end': fullMediaPreview ? '0px' : '24px',
								padding: fullMediaPreview
									? 0
									: '10px clamp(18px, 3vw, 32px) var(--workspace-panel-end)',
								...(fullMediaPreview
									? {
											display: 'flex',
											flexDirection: 'column' as const,
											minHeight: 0,
											overflow: 'hidden',
											'@media (max-width: 760px)': { minHeight: '70dvh' },
										}
									: {}),
							}}
						>
							{(!selected || isDirectory) && !creating ? (
								data.unavailable ? (
									<UnavailableFile
										orgSlug={data.orgSlug}
										reason={data.unavailable}
										explorerToggle={explorerToggle}
									/>
								) : showPackages ? (
									<WorkspaceRepoBrowser
										storageControls={storageControls}
										focusHandoff={columnFocusHandoff}
										finderHover={finderHover}
										pageData={data}
										orgSlug={data.orgSlug}
										query={packageDirectory}
										repo={repo}
										path={repoPath ?? ''}
										open={repoOpen}
										search={search}
									/>
								) : showTrash ? (
									<>
										<TrashView
											orgSlug={data.orgSlug}
											files={data.trashed}
											liveFiles={data.files}
											search={search}
											busy={busy}
											onDelete={(item) =>
												setContextAction({ item, action: 'delete' })
											}
											onRestore={(file) =>
												void manage(file, 'restore').then((restored) => {
													if (!restored) return
													toast.success(`Restored “${file.name}”.`, {
														action: {
															label: 'Open',
															onClick: () =>
																void router.navigate({
																	href: fileHref(file.id),
																}),
														},
													})
												})
											}
										/>
										{moreFiles}
									</>
								) : (
									<WorkspaceHome
										moreFiles={moreFiles}
										storageControls={storageControls}
										trashHref={
											embedded ? undefined : `/@${data.orgSlug}/-/files?trash=1`
										}
										focusHandoff={columnFocusHandoff}
										finderHover={finderHover}
										files={data.files}
										directory={isDirectory ? selected?.file : undefined}
										pageData={data}
										finderActive={finderActive}
										onSelectionChange={onFinderSelectionChange}
										onCommitRename={(item, name) =>
											manage(item, 'rename', { name })
										}
										onRename={(item) =>
											setContextAction({ item, action: 'rename' })
										}
										search={search}
										orgSlug={data.orgSlug}
										canCreate={(id) => data.writes_enabled && canCreateIn(id)}
										onDestinationChange={setBrowseDestination}
										onCreateOfficeFile={createOfficeFile}
										onCreatePageFromTemplate={openPageTemplate}
										onUpload={() => uploadInput.current?.click()}
									/>
								)
							) : (
								<>
									<div
										css={{
											...row,
											justifyContent: 'space-between',
											marginBottom: fullMediaPreview ? 0 : spacing.md,
											...(fullMediaPreview
												? {
														padding: `${spacing.sm} ${spacing.md} 0`,
														flexShrink: 0,
													}
												: {}),
										}}
									>
										{creating && !isPage ? (
											<div
												css={{
													display: 'flex',
													flexWrap: 'wrap',
													alignItems: 'end',
													gap: spacing.md,
													width: '100%',
													minWidth: 0,
												}}
											>
												<label
													css={{
														display: 'grid',
														gap: spacing.xs,
														flex: '1 1 220px',
														minWidth: 0,
														fontSize: 12,
														color: colors.textMuted,
													}}
												>
													{isDirectory ? 'Folder name' : 'File name'}
													<Input
														placeholder={
															isDirectory ? 'Untitled folder' : 'Untitled file'
														}
														value={name}
														maxLength={200}
														onChange={(event) => setName(event.target.value)}
													/>
												</label>
												{!isDirectory && (
													<label
														css={{
															display: 'grid',
															gap: spacing.xs,
															flex: '0 1 160px',
															minWidth: 0,
															fontSize: 12,
															color: colors.textMuted,
														}}
													>
														File type
														<Select
															value={mediaType}
															onChange={(event) =>
																setMediaType(
																	event.target
																		.value as FileMetadata['mediaType'],
																)
															}
														>
															<option value="text/markdown">Markdown</option>
															<option value="text/plain">Text</option>
															<option value="text/html">HTML</option>
															<option value="text/csv">CSV</option>
														</Select>
													</label>
												)}
											</div>
										) : collaboration ? null : (
											documentTitle
										)}
										<WorkspaceHeader document>
											{explorerToggle}
											{embedded && selected ? (
												<WorkspaceOpenFile href={fileHref(selected.file.id)} />
											) : (
												<>
													<WorkspaceBreadcrumbs
														files={data.files}
														directory={
															selected?.file ??
															data.files.find((file) => file.id === parentId)
														}
														orgSlug={data.orgSlug}
													/>
													{canCreateIn(selected?.file.parentId ?? parentId) &&
														data.writes_enabled && (
															<WorkspaceCreateMenu
																triggerId="files-create-document"
																canCreate
																canManageStorage={
																	data.canManageStorage &&
																	data.collaborationEnabled
																}
																orgSlug={data.orgSlug}
																parentId={selected?.file.parentId ?? parentId}
																onCreatePageFromTemplate={
																	openPageTemplate &&
																	(() =>
																		openPageTemplate(
																			selected?.file.parentId ?? parentId,
																		))
																}
																onCreateOfficeFile={(kind) =>
																	void createOfficeFile(
																		kind,
																		selected?.file.parentId ?? parentId,
																	)
																}
																onUpload={() => uploadInput.current?.click()}
															/>
														)}
												</>
											)}
											<span
												css={{ flex: 1 }}
												data-toolbar-break={isDirectory ? undefined : ''}
											/>
											{collaboration && (
												<div
													data-collaboration-toolbar=""
													ref={collaborationToolbar}
												/>
											)}
											{storageControls}

											{!binary &&
												!isPage &&
												!isDirectory &&
												// A saved version always shows as a preview.
												!historical &&
												(!nativeKind ||
													nativeKind === 'json' ||
													currentType === 'image/svg+xml') && (
													<Button
														variant="secondary"
														size="lg"
														css={button}
														aria-pressed={preview}
														onClick={() => setPreview(!preview)}
													>
														{preview
															? editable
																? 'Edit'
																: 'Source'
															: 'Preview'}
													</Button>
												)}

											{!collaboration &&
												isPage &&
												!historical &&
												(!creating || dirty) && (
													<span
														role="status"
														css={{
															color: colors.textMuted,
															fontSize: typography.fontSize.xs,
														}}
													>
														{conflict || message
															? 'Not saved'
															: saving
																? 'Saving…'
																: dirty
																	? 'Unsaved'
																	: 'Saved'}
													</span>
												)}
											{selected && (
												<Menu open={actionsOpen} onOpenChange={setActionsOpen}>
													<MenuTrigger
														render={
															<Button
																variant="secondary"
																size="lg"
																css={[button, iconButton]}
																aria-label="More actions"
																title="More actions"
															/>
														}
													>
														{renderIcon('dots-horizontal', { size: '16px' })}
													</MenuTrigger>
													<MenuContent aria-label="File actions" align="end">
														{canImportAsPage(selected.file) && (
															<MenuItem
																disabled={busy || dirty}
																onClick={() => {
																	void importAsPage(
																		selected.file,
																		historical?.id,
																	)
																}}
															>
																Import as Page
															</MenuItem>
														)}
														{canImportPowerPoint(selected.file) && (
															<MenuItem
																disabled={busy}
																onClick={() => {
																	void importPowerPoint(
																		selected.file,
																		historical?.id,
																	)
																}}
															>
																Import as presentation
															</MenuItem>
														)}
														{binary && editable && !historical && (
															<MenuItem
																disabled={busy}
																onClick={() => {
																	replacementInput.current?.click()
																}}
															>
																Replace file
															</MenuItem>
														)}
														{selected.access.write && (
															<>
																<MenuItem
																	disabled={busy || dirty}
																	onClick={() => {
																		setContextAction({
																			item: {
																				...selected.file,
																				access: selected.access,
																			},
																			action: 'rename',
																		})
																	}}
																>
																	Rename
																</MenuItem>
																<MenuItem
																	disabled={busy || dirty}
																	onClick={() => {
																		setContextAction({
																			item: {
																				...selected.file,
																				access: selected.access,
																			},
																			action: 'move',
																		})
																	}}
																>
																	Move to…
																</MenuItem>
															</>
														)}
														<MenuItem
															onClick={() => {
																// Without the picker there is no way back from an
																// old version, so closing returns to the current one.
																if (historyOpen) setHistorical(null)
																setHistoryOpen(!historyOpen)
															}}
														>
															{historyOpen
																? 'Close version history'
																: 'Version history'}
														</MenuItem>
														<MenuItem
															onClick={() => {
																setContextAction({
																	item: {
																		...selected.file,
																		access: selected.access,
																	},
																	action: 'details',
																})
															}}
														>
															Details &amp; permissions
														</MenuItem>
														{canDuplicatePage(selected.file) && (
															<MenuItem
																disabled={busy || dirty}
																onClick={() => {
																	void duplicatePage(
																		selected.file,
																		historical?.id,
																	)
																}}
															>
																Duplicate page content
															</MenuItem>
														)}
														{isPage && (
															<MenuItem
																onClick={() => {
																	exportMarkdown({
																		name: selected.file.name,
																		content: historical?.content ?? draft,
																	})
																}}
															>
																Export Markdown
															</MenuItem>
														)}
														{isPage && (
															<MenuItem
																onClick={() => {
																	void exportWord({
																		name: selected.file.name,
																		content: historical?.content ?? draft,
																	})
																}}
															>
																Download Word document
															</MenuItem>
														)}
														{isPage && (
															<MenuItem
																onClick={() => {
																	printPage({
																		name: selected.file.name,
																		content: historical?.content ?? draft,
																	})
																}}
															>
																Print page
															</MenuItem>
														)}
														<MenuItem
															onClick={() => {
																download()
															}}
														>
															{isPage ? 'Download JSON' : 'Download'}
														</MenuItem>
														{selected.access.delete && <MenuSeparator />}
														{selected.access.delete && (
															<MenuItem
																tone="danger"
																disabled={busy || dirty}
																onClick={() => {
																	setContextAction({
																		item: {
																			...selected.file,
																			access: selected.access,
																		},
																		action: 'trash',
																	})
																}}
															>
																Move to trash
															</MenuItem>
														)}
													</MenuContent>
												</Menu>
											)}
											{binary && editable && !historical && (
												<>
													<input
														ref={replacementInput}
														type="file"
														hidden
														onChange={(event) => {
															const file = event.currentTarget.files?.[0]
															event.currentTarget.value = ''
															if (file) void upload(file, true)
														}}
													/>
												</>
											)}
											{editable &&
												(!isPage || !!message || !!conflict || historical) &&
												(creating || dirty || historical) && (
													<Button
														variant="primary"
														size="lg"
														css={primary}
														disabled={busy || (!dirty && !historical)}
														onClick={() =>
															void save(historical?.content ?? draft)
														}
														pending={saving}
														pendingLabel="Saving…"
													>
														{historical ? 'Restore version' : 'Save'}
													</Button>
												)}
										</WorkspaceHeader>
									</div>
									{message && (
										<WorkspaceFileMessage
											message={message}
											onOpenStorage={openStorage}
											inset={fullMediaPreview}
										/>
									)}
									{historyOpen && selected && (
										<section
											aria-label="Version history"
											css={{
												display: 'flex',
												flexWrap: 'wrap',
												alignItems: 'center',
												gap: spacing.sm,
												minWidth: 0,
												paddingBlock: spacing.sm,
												marginBottom: spacing.md,
												borderBottom: `1px solid ${colors.border}`,
											}}
										>
											<label
												css={{
													display: 'flex',
													alignItems: 'center',
													flexWrap: 'wrap',
													gap: spacing.sm,
													flex: '1 1 230px',
													minWidth: 0,
													maxWidth: 520,
												}}
											>
												<span
													css={{
														flexShrink: 0,
														fontSize: typography.fontSize.sm,
														fontWeight: typography.fontWeight.semibold,
													}}
												>
													Version history
												</span>
												<Select
													css={{
														// Wide enough for a time and an author, so on a
														// phone it wraps below its label, not beside it.
														flex: '1 1 240px',
														minWidth: 0,
														textOverflow: 'ellipsis',
													}}
													aria-label="Version"
													disabled={busy}
													value={historical?.id ?? ''}
													onChange={async (event) => {
														const id = event.target.value
														if (!id) {
															setHistorical(null)
															return
														}
														setBusy(true)
														try {
															const result = await readFilePreview({
																data: {
																	orgSlug: data.orgSlug,
																	fileId,
																	revisionId: id,
																},
															})
															setHistorical({
																content: result.file.content,
																id,
															})
															setPreview(true)
														} catch {
															setMessage('Could not load this version.')
														} finally {
															setBusy(false)
														}
													}}
												>
													<option value="">
														{dirty ? 'Current draft' : 'Current version'}
													</option>
													{versionChoices.map((choice) => (
														<option
															key={choice.id}
															value={choice.id}
															title={choice.title}
														>
															{choice.label}
														</option>
													))}
												</Select>
											</label>
											{historyCursor && (
												<Button
													variant="secondary"
													size="lg"
													css={button}
													disabled={busy}
													onClick={async () => {
														if (!selected) return
														setBusy(true)
														try {
															const page = await readFileHistory({
																data: {
																	orgSlug: data.orgSlug,
																	fileId: selected.file.id,
																	cursor: historyCursor,
																},
															})
															setOlderHistory((current) => ({
																...current,
																[selected.file.id]: {
																	revisions: [
																		...(current[selected.file.id]?.revisions ??
																			[]),
																		...page.revisions,
																	],
																	cursor: page.nextCursor,
																},
															}))
														} catch {
															setMessage('Could not load older versions.')
														} finally {
															setBusy(false)
														}
													}}
												>
													Load older versions
												</Button>
											)}
											<Button
												variant="ghost"
												size="xs"
												iconOnly
												css={{ marginInlineStart: 'auto' }}
												aria-label="Close version history"
												title="Close version history"
												disabled={busy}
												onClick={() => {
													setHistoryOpen(false)
													setHistorical(null)
												}}
											>
												{renderIcon('close', { size: '16px' })}
											</Button>
										</section>
									)}
									{conflict && (
										<section
											aria-label="Save conflict"
											css={{
												...panel,
												display: 'grid',
												gap: spacing.sm,
												marginBottom: spacing.md,
												background: colors.surface,
											}}
										>
											<h3 css={{ margin: 0, fontSize: 15 }}>
												Someone saved a newer version
											</h3>
											<p
												role="status"
												css={{
													margin: 0,
													color: colors.textMuted,
													fontSize: 13,
												}}
											>
												Your draft is still here. Choose which version to keep.
											</p>
											{binary ? (
												<Button
													variant="secondary"
													size="lg"
													reloadDocument
													css={[
														button,
														{ justifySelf: 'start', textDecoration: 'none' },
													]}
													href={fileAssetUrl(
														data.orgSlug,
														fileId,
														conflict.revisionId,
														true,
													)}
												>
													Download latest version
												</Button>
											) : (
												<pre
													role="region"
													aria-label="Latest version"
													// oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Keyboard users need to scroll long revisions.
													tabIndex={0}
													css={{
														margin: 0,
														padding: `${spacing.sm} ${spacing.md}`,
														background: colors.background,
														border: `1px solid ${colors.borderSubtle}`,
														borderRadius: 6,
														whiteSpace: 'pre-wrap',
														overflowWrap: 'anywhere',
														maxHeight: '25vh',
														overflow: 'auto',
													}}
												>
													{conflict.content}
												</pre>
											)}
											<div css={row}>
												<Button
													variant="secondary"
													size="lg"
													css={button}
													onClick={() => {
														setDraft(binary ? '' : conflict.content)
														setSaved(binary ? '' : conflict.content)
														setBase(conflict.revisionId)
														setHistorical(null)
														setConflict(null)
														setPendingWrite(null)
													}}
												>
													Load latest
												</Button>
												<Button
													variant="primary"
													size="lg"
													css={primary}
													disabled={busy}
													onClick={() =>
														void save(
															historical?.content ?? draft,
															conflict.revisionId,
														)
													}
												>
													Save my version
												</Button>
											</div>
										</section>
									)}
									{historical && (
										<p
											role="status"
											css={{
												color: colors.textMuted,
												fontSize: 12,
												margin: `0 0 ${spacing.md}`,
											}}
										>
											Viewing a saved version. Restoring creates a new revision.
										</p>
									)}
									{isDirectory ? (
										selected ? (
											<WorkspaceHome
												files={data.files}
												search={search}
												orgSlug={data.orgSlug}
												canCreate={(id) =>
													data.writes_enabled && canCreateIn(id)
												}
												directory={selected.file}
												storageControls={storageControls}
												onDestinationChange={setBrowseDestination}
												onCreateOfficeFile={createOfficeFile}
												onCreatePageFromTemplate={openPageTemplate}
												onUpload={() => uploadInput.current?.click()}
											/>
										) : null
									) : collaboration && selected && !hydrated ? (
										<LoadingIndicator label="Connecting to file" />
									) : collaboration && selected ? (
										<Suspense
											fallback={<LoadingIndicator label="Connecting to file" />}
										>
											<CollaborativeFileView
												key={selected.file.id}
												workbookFilterView={workbookFilterView}
												workbookRange={workbookRange}
												workbookSheet={workbookSheet}
												onCopyWorkbookSheet={copyWorkbookSheet}
												sheetCopyDestinations={sheetCopyDestinations}
												onCopySheetToExistingWorkbook={
													copySheetToExistingWorkbook
												}
												orgSlug={data.orgSlug}
												onSharePresentation={() => {
													const item = data.files.find(
														(file) => file.id === selected.file.id,
													)
													if (item)
														setContextAction({ item, action: 'details' })
												}}
												fileId={selected.file.id}
												personId={data.personId}
												name={selected.file.name}
												mediaType={currentType}
												binary={binary}
												content={draft}
												files={assetFiles}
												linkFiles={data.files}
												renderFile={renderEmbed}
												renderPreviewFile={(id, reference) =>
													renderEmbed(id, reference, true)
												}
												loadLinkTitle={loadLinkTitle}
												toolbarRef={collaborationToolbar}
												canManageStorage={data.canManageStorage}
												revisionId={selected.file.revisionId!}
												onVersionChange={() => {
													if (binary) void refresh()
													else storage.refreshAfterEdit()
												}}
												title={documentTitle}
												pageChildren={
													<>
														{data.files
															.filter(
																(file) =>
																	file.parentId === selected.file.id &&
																	!embeddedFileIds.has(file.id),
															)
															.map((file) => (
																<SiteLink
																	key={file.id}
																	data-workspace-item={file.id}
																	href={fileHref(file.id)}
																	css={{
																		display: 'flex',
																		gap: spacing.sm,
																		alignItems: 'center',
																		padding: `calc(${spacing.xs} * 5 / 4) 0`,
																	}}
																>
																	<FileGlyph
																		mediaType={file.mediaType}
																		name={file.name}
																	/>
																	{file.name}
																</SiteLink>
															))}
														<PageBacklinks
															key={selected.file.id}
															orgSlug={data.orgSlug}
															fileId={selected.file.id}
														/>
													</>
												}
												fillPane={fillTextPane}
												renderPreview={
													binary || showFileViewer
														? (content) => (
																<FileViewer
																	orgSlug={data.orgSlug}
																	fileId={selected.file.id}
																	revisionId={null}
																	name={selected.file.name}
																	mediaType={currentType}
																	content={binary ? undefined : content}
																/>
															)
														: preview && !isPage
															? (content) => (
																	<FilePreview
																		key={
																			selected.file.id +
																			':' +
																			(selected.file.parentId ?? '')
																		}
																		orgSlug={data.orgSlug}
																		content={content}
																		mediaType={currentType}
																		fill={fullHtmlPreview || fillTextPane}
																		resolveAsset={workspaceHtmlAssetResolver(
																			data.orgSlug,
																			data.files,
																			selected.file,
																		)}
																	/>
																)
															: undefined
												}
											/>
										</Suspense>
									) : currentType === workspacePresentationMediaType ? (
										<WorkspacePresentationView
											showNotes
											orgSlug={data.orgSlug}
											name={selected?.file.name ?? name}
											fileId={selected?.file.id}
											dataRevision={
												selected && historical
													? { fileId: selected.file.id, id: historical.id }
													: undefined
											}
											content={historical?.content ?? draft}
										/>
									) : currentType === workspaceWorkbookMediaType ? (
										<WorkspaceWorkbookGrid
											name={selected?.file.name ?? name}
											filterViewId={workbookFilterView}
											rangeLink={workbookRange}
											sheetLink={workbookSheet}
											onCopySheetToWorkbook={copyWorkbookSheet}
											sheetCopyDestinations={sheetCopyDestinations}
											onCopySheetToExistingWorkbook={
												copySheetToExistingWorkbook
											}
											workbookHref={
												selected && !historical
													? fileHref(selected.file.id)
													: undefined
											}
											content={historical?.content ?? draft}
										/>
									) : isPage ? (
										<div
											css={{
												padding: `0 0 ${spacing.xl}`,
											}}
										>
											<Suspense
												fallback={<LoadingIndicator label="Loading page" />}
											>
												<WorkspacePageEditor
													orgSlug={data.orgSlug}
													pageId={selected?.file.id}
													content={historical?.content ?? draft}
													onChange={
														editable &&
														!historical &&
														(!busy || (saving && !creating))
															? setDraft
															: undefined
													}
													files={assetFiles}
													linkFiles={data.files}
													renderFile={renderEmbed}
													loadLinkTitle={loadLinkTitle}
												/>
											</Suspense>
											<div
												css={{
													maxWidth: workspaceProse.width,
													marginInline: 'auto',
												}}
											>
												{selected &&
													data.files
														.filter(
															(file) =>
																file.parentId === selected.file.id &&
																!embeddedFileIds.has(file.id),
														)
														.map((file) => (
															<SiteLink
																key={file.id}
																data-workspace-item={file.id}
																href={fileHref(file.id)}
																css={{
																	display: 'flex',
																	gap: spacing.sm,
																	alignItems: 'center',
																	padding: `${spacing.xs} 0`,
																}}
															>
																<FileGlyph
																	mediaType={file.mediaType}
																	name={file.name}
																/>
																{file.name}
															</SiteLink>
														))}
											</div>
										</div>
									) : binary || showFileViewer ? (
										<FileViewer
											orgSlug={data.orgSlug}
											fileId={fileId}
											revisionId={historical?.id ?? base}
											name={selected?.file.name ?? name}
											mediaType={currentType}
											content={
												binary ? undefined : (historical?.content ?? draft)
											}
										/>
									) : preview || historical ? (
										<FilePreview
											key={
												selected &&
												selected.file.id + ':' + (selected.file.parentId ?? '')
											}
											orgSlug={data.orgSlug}
											content={historical?.content ?? draft}
											mediaType={currentType}
											fill={fullHtmlPreview}
											resolveAsset={
												selected
													? workspaceHtmlAssetResolver(
															data.orgSlug,
															data.files,
															selected.file,
														)
													: undefined
											}
										/>
									) : (
										<>
											<ShortcutContext id="editor" />
											{/* oxlint-disable-next-line kody-custom/no-raw-form-control -- borderless source editor surface */}
											<textarea
												css={sourceCss}
												aria-label="Document text"
												spellCheck={false}
												readOnly={!editable || busy}
												value={draft}
												onChange={(event) => {
													setDraft(event.target.value)
													setMessage('')
												}}
											/>
										</>
									)}
									<div
										css={{
											...row,
											justifyContent: 'space-between',
											marginTop: fullMediaPreview ? 0 : spacing.sm,
											display: fullMediaPreview && !dirty ? 'none' : 'flex',
											flexShrink: 0,
											color: colors.textMuted,
											fontSize: typography.fontSize.xs,
										}}
									>
										<span>{dirty && !isPage && 'Unsaved changes'}</span>
									</div>
								</>
							)}
						</section>
					)}
				</WorkspaceExplorerLayout>
			</section>
			{templateDestination && (
				<WorkspacePageTemplateDialog
					files={data.files}
					busy={busy}
					error={message}
					onClose={() => {
						setTemplateDestination(undefined)
						setMessage('')
					}}
					onCreate={async (file, name) => {
						if (
							await duplicatePage(file, undefined, {
								name,
								parentId: templateDestination.parentId,
							})
						)
							setTemplateDestination(undefined)
					}}
				/>
			)}
			{PagePrintDialog && printSource && (
				<Suspense
					fallback={<LoadingIndicator label="Preparing print preview" />}
				>
					<PagePrintDialog
						source={printSource}
						onClose={() => setPrintSource(undefined)}
					/>
				</Suspense>
			)}
			{FilePermissionsPanel && contextAction?.action === 'details' && (
				<Suspense fallback={<LoadingIndicator label="Loading permissions" />}>
					<FilePermissionsPanel
						key={contextAction.item.id}
						item={contextAction.item}
						orgSlug={data.orgSlug}
						onClose={() => setContextAction(null)}
						onAccessChange={() => {
							void refreshAccess()
						}}
					/>
				</Suspense>
			)}
			{FileActionDialog &&
				contextAction &&
				contextAction.action !== 'details' && (
					<Suspense
						fallback={<LoadingIndicator label="Opening file options" />}
					>
						<FileActionDialog
							collaborationEnabled={data.collaborationEnabled}
							key={contextAction.item.id + contextAction.action}
							item={contextAction.item}
							action={contextAction.action}
							destinations={data.files
								.filter(
									(file) =>
										isWorkspaceContainer(file.mediaType) &&
										file.access.write &&
										!isDescendant(data.files, file.id, contextAction.item.id),
								)
								.map((file) => ({
									id: file.id,
									name: itemPath(data.files, file.id),
								}))}
							canCreate={data.can_create}
							busy={busy}
							orgSlug={data.orgSlug}
							onClose={() => setContextAction(null)}
							onSubmit={(changes) => {
								if (contextAction.action === 'details')
									return Promise.resolve(false)
								if (contextAction.action === 'delete')
									return deleteForever(contextAction.item)
								return manage(contextAction.item, contextAction.action, changes)
							}}
						/>
					</Suspense>
				)}
		</ContextMenuSurface>
	)
}
function isDescendant(
	files: Array<FileMetadata>,
	id: string,
	ancestorId: string,
) {
	const visited = new Set<string>()
	let current: string | undefined = id
	while (current && !visited.has(current)) {
		if (current === ancestorId) return true
		visited.add(current)
		current = files.find((file) => file.id === current)?.parentId
	}
	return false
}

function itemPath(files: Array<FileMetadata>, id: string) {
	const path: Array<string> = []
	const visited = new Set<string>()
	let current: string | undefined = id
	while (current && !visited.has(current)) {
		visited.add(current)
		const file = files.find((file) => file.id === current)
		if (!file) break
		path.unshift(file.name)
		current = file.parentId
	}
	return path.join(' / ')
}

/** Stands in for a linked file that the viewer can no longer open. */
function UnavailableFile({
	orgSlug,
	reason,
	explorerToggle,
}: {
	orgSlug: string
	reason: NonNullable<PageData['unavailable']>
	explorerToggle: ReactNode
}) {
	return (
		<div css={{ width: '100%', margin: `${spacing.sm} auto 0` }}>
			{explorerToggle}
			<WorkspaceFileStatus
				message={
					reason === 'trashed'
						? 'This file is in Trash.'
						: 'This file is not available. It may have been deleted, or you may not have access to it.'
				}
				action={
					reason === 'trashed'
						? { label: 'View trash', href: `/@${orgSlug}/-/files?trash=1` }
						: { label: 'Back to Files', href: `/@${orgSlug}/-/files` }
				}
			/>
		</div>
	)
}

function TrashView({
	onDelete,
	orgSlug,
	files,
	liveFiles,
	search,
	busy,
	onRestore,
}: {
	orgSlug: string
	files: PageData['trashed']
	/** Items outside the trash, to name where a trashed item came from. */
	liveFiles: PageData['files']
	search: string
	busy: boolean
	onDelete: (file: PageData['trashed'][number]) => void
	onRestore: (file: FileMetadata) => void
}) {
	const parents = new Set(files.map((file) => file.parentId))
	const names = new Map(
		[...liveFiles, ...files].map((file) => [file.id, file.name]),
	)
	const visible = files.filter((file) =>
		file.name.toLowerCase().includes(search.toLowerCase()),
	)
	return (
		<div css={{ width: '100%', margin: `${spacing.sm} auto 0` }}>
			<WorkspaceHeader>
				<WorkspaceBreadcrumbs
					files={[]}
					orgSlug={orgSlug}
					collection={{ name: 'Trash', href: `/@${orgSlug}/-/files?trash=1` }}
				/>
			</WorkspaceHeader>
			{files.length > 0 && (
				<p
					css={{
						margin: 0,
						padding: `0 ${spacing.sm} ${spacing.sm}`,
						color: colors.textMuted,
						fontSize: typography.fontSize.xs,
					}}
				>
					Trash still uses space. Permanently deleting a file removes all its
					versions for everyone.
				</p>
			)}
			<ul css={{ listStyle: 'none', margin: 0, padding: 0 }}>
				{visible.map((file) => {
					const from = trashedFrom(file, names)
					return (
						<li
							key={file.id}
							data-workspace-item={file.id}
							css={{
								...row,
								flexWrap: 'nowrap',
								padding: `${spacing.sm} ${spacing.sm}`,
								minHeight: 36,
								borderBottom: `1px solid ${colors.borderSubtle}`,
							}}
						>
							<FileGlyph mediaType={file.mediaType} name={file.name} />
							<span
								css={{
									display: 'flex',
									flexWrap: 'wrap',
									alignItems: 'baseline',
									columnGap: spacing.md,
									flex: 1,
									minWidth: 0,
								}}
							>
								<span
									title={file.name}
									css={{
										flex: '1 1 12rem',
										minWidth: 0,
										overflow: 'hidden',
										textOverflow: 'ellipsis',
										whiteSpace: 'nowrap',
									}}
								>
									{file.name}
								</span>
								<span
									css={{
										minWidth: 0,
										overflow: 'hidden',
										textOverflow: 'ellipsis',
										whiteSpace: 'nowrap',
										color: colors.textMuted,
										fontSize: typography.fontSize.xs,
									}}
								>
									{from}
									{from && file.trashedAt && ' · '}
									{file.trashedAt && (
										<>
											Trashed{' '}
											<time dateTime={file.trashedAt} title={file.trashedAt}>
												{fileDate.format(new Date(file.trashedAt))}
											</time>
										</>
									)}
								</span>
							</span>
							{file.access.delete && (
								<Button
									variant="secondary"
									size="lg"
									css={button}
									aria-label={`Restore ${file.name}`}
									disabled={busy}
									onClick={() => onRestore(file)}
								>
									Restore
								</Button>
							)}
							{file.access.delete && !parents.has(file.id) && (
								<Button
									type="button"
									variant="ghost"
									size="sm"
									iconOnly
									aria-label={`Delete ${file.name} permanently`}
									title="Delete permanently"
									disabled={busy}
									onClick={() => onDelete(file)}
								>
									<WorkspaceIcon name="trash" />
								</Button>
							)}
						</li>
					)
				})}
			</ul>
			{!visible.length &&
				(search ? (
					<WorkspaceFileStatus message="No matches." />
				) : (
					<WorkspaceEmptyTrash />
				))}
		</div>
	)
}

/** Where a trashed item was, when the viewer can still see that place. */
function trashedFrom(
	file: Pick<FileMetadata, 'parentId'>,
	names: ReadonlyMap<string, string>,
) {
	if (!file.parentId) return 'From Files'
	const parent = names.get(file.parentId)
	return parent ? `From ${parent}` : null
}

function WorkspaceRepoBrowser({
	storageControls,
	focusHandoff,
	finderHover,
	pageData,
	orgSlug,
	query,
	repo,
	path,
	open,
	search,
}: {
	storageControls?: ReactNode
	focusHandoff: RefObject<string | null>
	finderHover: [boolean, (value: boolean) => void]
	pageData: PageData
	orgSlug: string
	query: ReturnType<typeof useWorkspacePackages>
	repo?: string
	path: string
	open?: boolean
	search: string
}) {
	const router = useRouter()
	const { actorKey } = useMatchedPageScope()
	const owner = query.data?.profile.username ?? orgSlug
	const repos = (query.data?.packages ?? []).filter(
		(item) => item.canOpenDetail !== false,
	)
	const selectedRepo = query.isError
		? undefined
		: repos.find((item) => item.kodyId === repo)
	const appHref = selectedRepo?.appHref
	const launch = useWorkspaceAppLink(owner, selectedRepo?.kodyId, appHref)
	const tree = useQuery({
		queryKey: ['workspace-repo-tree', actorKey, owner, repo],
		enabled: !!selectedRepo,
		meta: { actorKey },
		retry: (count, error) => !isNotFound(error) && count < 3,
		queryFn: () =>
			loadWorkspaceRepoFiles({
				data: { username: owner, kodyId: selectedRepo!.kodyId, path: '' },
			}),
	})
	const entries = new Map<
		string,
		{ repo: string; path: string; file: PageData['files'][number] }
	>()
	function add(
		item: (typeof repos)[number],
		path: string,
		folder: boolean,
		parentId?: string,
	) {
		const id = encodeURIComponent(JSON.stringify([item.kodyId, path]))
		if (!entries.has(id)) {
			const name = path.split('/').at(-1) || item.name
			entries.set(id, {
				repo: item.kodyId,
				path,
				file: {
					id,
					name,
					parentId,
					mediaType: folder
						? workspaceDirectoryMediaType
						: detectFileMediaType(name, ''),
					revisionId: null,
					createdAt: item.createdAt,
					updatedAt: item.updatedAt,
					revisions: [],
					access: {
						write: false,
						delete: false,
						manage_access: false,
						comment: false,
					},
				},
			})
		}
		return id
	}
	for (const item of repos) {
		const id = add(item, '', true, packagesFolder.id)
		if (item.kodyId !== selectedRepo?.kodyId || tree.isError) continue
		for (const filePath of tree.data?.paths ?? []) {
			const parts = filePath.split('/')
			let parentId = id
			for (let index = 0; index < parts.length; index++)
				parentId = add(
					item,
					parts.slice(0, index + 1).join('/'),
					index < parts.length - 1,
					parentId,
				)
		}
	}
	const root = packagesDirectoryHref(orgSlug)
	const href = (id: string) => {
		const entry = entries.get(id)
		return entry
			? repoWorkspaceHref(orgSlug, entry.repo, entry.path)
			: id === packagesFolder.id
				? root
				: `/@${orgSlug}/-/files?file=${id}`
	}
	const active = entries.get(
		encodeURIComponent(JSON.stringify([repo, path])),
	)?.file
	const loadingRepoId =
		selectedRepo && tree.isPending
			? encodeURIComponent(JSON.stringify([selectedRepo.kodyId, '']))
			: undefined

	const folder = active && isWorkspaceContainer(active.mediaType)
	const directory = folder
		? active
		: active?.parentId
			? entries.get(active.parentId)?.file
			: undefined

	const openHref = (id: string) => {
		const entry = entries.get(id)
		return entry && !isWorkspaceContainer(entry.file.mediaType)
			? repoWorkspaceHref(orgSlug, entry.repo, entry.path, true)
			: href(id)
	}
	const fullFile = open && active && !folder && selectedRepo
	useHotkey(
		appHotkeys['files.parent'],
		(event) => {
			if (!fullFile || !active) return
			event.preventDefault()
			focusHandoff.current = active.id
			void router.navigate({ href: href(active.id), resetScroll: false })
		},
		{ enabled: Boolean(fullFile), preventDefault: false },
	)
	if (fullFile && active)
		return (
			<>
				<ShortcutContext id="files" />
				<WorkspaceRepoPreview
					owner={owner}
					repo={selectedRepo.kodyId}
					path={path}
					refName={tree.data?.commit}
					file={active}
					orgSlug={orgSlug}
					header={
						<WorkspaceBreadcrumbs
							files={[...entries.values()].map(({ file }) => file)}
							directory={active}
							orgSlug={orgSlug}
							itemHref={href}
							collection={{ name: 'Apps & Packages', href: root }}
						/>
					}
				/>
			</>
		)

	if (isNotFound(query.error))
		return (
			<WorkspaceFileStatus message="You don’t have access to repositories in this workspace." />
		)
	if (query.isError)
		return (
			<WorkspaceFileStatus
				message="Could not load repositories."
				action={{ label: 'Try again', run: () => void query.refetch() }}
			/>
		)
	return (
		<>
			{repo && !query.isPending && !selectedRepo && (
				<WorkspaceFileStatus message="Repository unavailable." />
			)}
			{selectedRepo && tree.isSuccess && path && !active && (
				<WorkspaceFileStatus message="File or folder unavailable." />
			)}
			{tree.isError && (
				<WorkspaceFileStatus
					message="Could not load repository files."
					action={{ label: 'Try again', run: () => void tree.refetch() }}
				/>
			)}
			<WorkspaceHome
				storageControls={storageControls}
				focusHandoff={focusHandoff}
				finderHover={finderHover}
				files={Array.from(entries.values(), (entry) => entry.file)}
				directory={directory}
				finderActive={active?.id ?? loadingRepoId}
				onSelectionChange={(id) => {
					const inRepositories =
						id && (entries.has(id) || id === packagesFolder.id)
					if (id && !inRepositories) focusHandoff.current = id
					void router.navigate({
						href: inRepositories
							? href(id)
							: `/@${orgSlug}/-/files${id ? `?active=${id}` : ''}`,
						resetScroll: false,
					})
				}}
				search={search}
				orgSlug={orgSlug}
				canCreate={() => false}
				repoBrowser={{
					loadingFolderId: query.isPending ? packagesFolder.id : loadingRepoId,
					columnFiles: [
						packagesFolder,
						...pageData.files,
						...Array.from(entries.values(), (entry) => entry.file),
					],
					href,
					openHref,
					opened: folder ? undefined : active,
					actions: selectedRepo && (
						<>
							{appHref && (
								<Button
									variant="secondary"
									size="lg"
									css={button}
									reloadDocument
									href={appHref}
									{...launch}
								>
									Open app
								</Button>
							)}
							<Button
								variant="secondary"
								size="lg"
								css={button}
								href={routes.communityPackage.href({
									username: owner,
									kodyId: selectedRepo.kodyId,
								})}
							>
								{selectedRepo.hasPackage
									? 'Package details'
									: 'Repository details'}
							</Button>
						</>
					),
					renderPreview: (file) => {
						const entry = entries.get(file.id)
						return entry && !isWorkspaceContainer(file.mediaType) ? (
							<WorkspaceRepoPreview
								owner={owner}
								repo={entry.repo}
								path={entry.path}
								refName={tree.data?.commit}
								file={file}
								orgSlug={orgSlug}
								inline
								header={<WorkspaceOpenFile href={openHref(file.id)} />}
							/>
						) : pageData.files.some((item) => item.id === file.id) ? (
							<WorkspaceDocumentPanel data={pageData} metadata={file} />
						) : null
					},
				}}
			/>
		</>
	)
}

function WorkspaceOpenFile({ href }: { href: string }) {
	return (
		<Button
			href={href}
			variant="secondary"
			size="lg"
			css={[
				button,
				{
					display: 'inline-flex',
					alignItems: 'center',
					gap: spacing.sm,
					textDecoration: 'none',
				},
			]}
		>
			<WorkspaceIcon name="open" />
			Open
		</Button>
	)
}

function WorkspaceRepoPreview(
	props: Parameters<typeof WorkspaceRepoPreviewContent>[0] & {
		header: ReactNode
		inline?: boolean
	},
) {
	const { header, inline, ...preview } = props
	return (
		<div
			css={{
				display: 'flex',
				flexDirection: 'column',
				flex: 1,
				minHeight: 0,
				'& > [data-workspace-toolbar]': {
					'--workspace-panel-gutter': inline ? '0px' : undefined,
					paddingBlock: inline ? 7 : undefined,
				},
			}}
		>
			<WorkspaceHeader document>{header}</WorkspaceHeader>
			<WorkspaceRepoPreviewContent {...preview} />
		</div>
	)
}

function WorkspaceRepoPreviewContent({
	owner,
	repo,
	path,
	refName,
	file,
	orgSlug,
}: {
	owner: string
	repo: string
	path: string
	refName?: string
	file: FileMetadata
	orgSlug: string
}) {
	const { actorKey } = useMatchedPageScope()
	const query = useQuery({
		queryKey: ['workspace-repo-preview', actorKey, owner, repo, path, refName],
		meta: { actorKey },
		retry: (count, error) => !isNotFound(error) && count < 3,
		queryFn: () =>
			loadWorkspaceRepoFiles({
				data: { username: owner, kodyId: repo, path, ref: refName },
			}),
	})
	if (query.isPending) return <LoadingIndicator label="Loading file" />
	if (query.isError)
		return (
			<WorkspaceFileStatus
				message="Could not load this file."
				action={{ label: 'Try again', run: () => void query.refetch() }}
			/>
		)
	const { content, mediaHref, rawHref } = query.data
	const assetUrl = mediaHref ?? rawHref
	if (fileViewerKind(file.name, file.mediaType) && assetUrl)
		return (
			<FileViewer
				orgSlug={orgSlug}
				fileId={file.id}
				revisionId={null}
				name={file.name}
				mediaType={file.mediaType}
				content={content ?? undefined}
				assetUrl={assetUrl}
			/>
		)
	if (content != null)
		return (
			<FilePreview
				orgSlug={orgSlug}
				content={content}
				mediaType={file.mediaType}
			/>
		)
	return (
		<WorkspaceFileStatus
			message="Preview unavailable."
			action={rawHref ? { label: 'Open raw file', href: rawHref } : undefined}
		/>
	)
}

function WorkspaceHome({
	files,
	moreFiles,
	focusHandoff,
	finderHover,
	repoBrowser,
	search,
	orgSlug,
	canCreate,
	directory,
	onDestinationChange,
	onUpload,
	onCreateOfficeFile,
	onCreatePageFromTemplate,
	pageData,
	storageControls,
	trashHref,
	finderActive,
	onSelectionChange,
	onRename,
	onCommitRename,
}: {
	moreFiles?: ReactNode
	repoBrowser?: {
		columnFiles: Array<FileMetadata>
		loadingFolderId?: string
		href: (id: string) => string
		openHref: (id: string) => string
		renderPreview: (file: FileMetadata) => ReactNode
		opened?: FileMetadata
		actions?: ReactNode
	}
	focusHandoff?: RefObject<string | null>
	finderHover?: [boolean, (value: boolean) => void]
	pageData?: PageData
	storageControls?: ReactNode
	trashHref?: string
	finderActive?: string
	onSelectionChange?: (id: string | undefined) => void
	onCommitRename?: (
		item: PageData['files'][number],
		name: string,
	) => Promise<boolean | undefined>
	onRename?: (item: PageData['files'][number]) => void
	files: PageData['files']
	search: string
	orgSlug: string
	canCreate: (id?: string) => boolean
	onUpload?: () => void
	onCreatePageFromTemplate?: (parentId?: string) => void
	onCreateOfficeFile?: (
		kind: 'workbook' | 'presentation',
		parentId?: string,
	) => void
	directory?: FileMetadata
	onDestinationChange?: (id: string | undefined) => void
}) {
	const filter = 'all' as 'all' | 'pages' | 'folders' | 'files'
	const localHover = useState(true)
	const [pointerHover, setPointerHover] = finderHover ?? localHover
	const [columnParent, setColumnParent] = useState<string | undefined>(
		directory?.id,
	)
	const creationParent = columnParent ?? directory?.id
	const { ready, view, thumbnailSize, changeView, resizeThumbnails } =
		useFileBrowserPreferences()
	const { columnRootId, galleryActiveId } = workspaceBrowserSelection(
		view,
		directory?.id ?? (repoBrowser ? packagesFolder.id : undefined),
		finderActive,
	)
	const browserRoot = useRef<HTMLDivElement>(null)
	const [renamingId, setRenamingId] = useState<string | null>(null)
	const router = useRouter()
	useFileItemHotkeys({
		target: browserRoot,
		onOpen: (id) => {
			void router.navigate({
				href:
					id === 'system:packages'
						? packagesDirectoryHref(orgSlug)
						: (repoBrowser?.openHref(id) ?? `/@${orgSlug}/-/files?file=${id}`),
			})
		},
		onRename: (id) => {
			const item = files.find((file) => file.id === id)
			if (item?.access.write) {
				if (view === 'columns' && !search) setRenamingId(id)
				else onRename?.(item)
			}
		},
	})

	useHotkey(
		appHotkeys['files.parent'],
		(event) => {
			if (event.defaultPrevented || !onSelectionChange) return
			const item = (event.target as Element).closest<HTMLElement>(
				'[data-browser-item]',
			)
			const file = files.find((file) => file.id === item?.dataset.browserItem)
			if (!file) return
			event.preventDefault()
			onSelectionChange(file.parentId)
			const parent = file.parentId
				? browserRoot.current?.querySelector<HTMLElement>(
						`[data-browser-item="${file.parentId}"]`,
					)
				: browserRoot.current?.querySelector<HTMLElement>(
						'nav[aria-label="Workspace root"]',
					)
			parent?.focus({ preventScroll: true })
		},
		{
			target: browserRoot,
			ignoreInputs: true,
			ignoreDefaultPrevented: true,
			preventDefault: false,
		},
	)

	const flat = !!search
	useExternalInstanceSync(() => {
		if (view !== 'columns' || flat) {
			const active =
				view === 'gallery'
					? files.find((file) => file.id === galleryActiveId)
					: undefined
			const id = active
				? isWorkspaceContainer(active.mediaType)
					? active.id
					: active.parentId
				: directory?.id
			setColumnParent(id)
			onDestinationChange?.(id)
		}
	}, [view, flat, directory?.id, onDestinationChange, galleryActiveId, files])

	const [sort, setSort] = useState<'updated' | 'name'>('name')
	const byId = new Map(files.map((file) => [file.id, file]))
	const visible = files
		.filter(
			(file) =>
				(directory
					? file.parentId === directory.id
					: flat || !file.parentId || !byId.has(file.parentId)) &&
				file.name.toLowerCase().includes(search.toLowerCase()) &&
				(filter === 'all' ||
					(filter === 'pages' && file.mediaType === workspacePageMediaType) ||
					(filter === 'folders' &&
						file.mediaType === workspaceDirectoryMediaType) ||
					(filter === 'files' && !isWorkspaceContainer(file.mediaType))),
		)
		.sort((a, b) =>
			sort === 'name'
				? compareNaturalText(a.name, b.name)
				: b.updatedAt.localeCompare(a.updatedAt) ||
					compareNaturalText(a.name, b.name),
		)
	const galleryActive = files.find((file) => file.id === galleryActiveId)
	const galleryFiles =
		!flat &&
		galleryActive &&
		!visible.some((file) => file.id === galleryActive.id)
			? files
					.filter((file) => file.parentId === galleryActive.parentId)
					.sort((a, b) =>
						sort === 'name'
							? compareNaturalText(a.name, b.name)
							: b.updatedAt.localeCompare(a.updatedAt),
					)
			: visible

	const emptyFolder = (
		<WorkspaceEmptyFolder
			actions={
				!repoBrowser && canCreate(creationParent) ? (
					<WorkspaceEmptyFolderActions
						newPageHref={workspaceNewPageHref(orgSlug, creationParent)}
						onUpload={onUpload}
					/>
				) : undefined
			}
		/>
	)
	const href =
		repoBrowser?.href ?? ((id: string) => `/@${orgSlug}/-/files?file=${id}`)
	const [tableToolbar, setTableToolbar] = useState<HTMLDivElement | null>(null)
	const [tableState, setTableState] = useState<RecordTableState>({
		sorting: [{ id: 'name', desc: false }],
		columnFilters: [],
		globalFilter: '',
		pagination: { pageIndex: 0, pageSize: 50 },
	})

	const mediaTypeNames: Record<string, string> = {
		[workspaceDirectoryMediaType]: 'Folder',
		[workspacePageMediaType]: 'Page',
		[workspaceWorkbookMediaType]: 'Workbook',
		[workspacePresentationMediaType]: 'Presentation',
		'text/markdown': 'Markdown',
		'text/csv': 'CSV',
		'text/html': 'HTML',
		'text/plain': 'Text',
	}
	const viewerKindNames: Record<string, string> = {
		image: 'Image',
		pdf: 'PDF',
		video: 'Video',
		audio: 'Audio',
		docx: 'Word document',
		xlsx: 'Excel workbook',
		pptx: 'PowerPoint',
		zip: 'ZIP archive',
		json: 'JSON',
	}
	const typeName = (file: FileMetadata) =>
		mediaTypeNames[file.mediaType] ??
		viewerKindNames[fileViewerKind(file.name, file.mediaType) ?? ''] ??
		'File'
	if (!ready) return <LoadingIndicator label="Loading files" />

	return (
		<div
			ref={browserRoot}
			data-upload-directory={directory?.id ?? ''}
			onKeyDownCapture={(event) => {
				if (
					[
						'ArrowDown',
						'ArrowUp',
						'ArrowLeft',
						'ArrowRight',
						'Home',
						'End',
					].includes(event.key)
				)
					setPointerHover(false)
			}}
			onPointerMoveCapture={(event) => {
				if (event.pointerType === 'mouse') setPointerHover(true)
			}}
			css={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 }}
		>
			<ShortcutContext id="files" />
			<div
				data-sorted-by={tableState.sorting[0]?.id}
				css={{
					margin: `${spacing.sm} auto 0`,
					display: 'flex',
					flexDirection: 'column',
					minHeight: 0,
					flex: 1,
					width: '100%',
					maxWidth: undefined,
					// On a phone the Detailed list keeps the name and one more value:
					// the size while sorting by size, otherwise when it changed.
					// The other columns pushed the row wider than the screen, and the
					// name ran off the edge without an ellipsis.
					'@container (max-width: 620px)': {
						'& table[aria-label="Workspace items"]': {
							minWidth: 0,
							'&, & thead, & tbody': { display: 'block' },
							'& tr': {
								display: 'grid',
								gridTemplateColumns: 'minmax(0, 1fr) auto',
							},
							// The headings of Size and Modified stay, so both still sort.
							'& thead tr': {
								gridTemplateColumns: 'minmax(0, 1fr) auto auto',
							},
							// Stretched cells share one height, so the row rule under
							// them is a single line.
							'& td[data-label]': { display: 'flex', alignItems: 'center' },
							'& th:not([data-column="name"], [data-column="size"], [data-column="updated"]), & td[data-label]:not([data-primary], [data-label="Size"], [data-label="Modified"])':
								{ display: 'none' },
							'& td:is([data-label="Size"], [data-label="Modified"])': {
								whiteSpace: 'nowrap',
								color: colors.textMuted,
							},
						},
						'&[data-sorted-by="size"] tbody td[data-label="Modified"], &:not([data-sorted-by="size"]) tbody td[data-label="Size"]':
							{ display: 'none' },
					},
				}}
			>
				<WorkspaceHeader>
					{view === 'columns' &&
					(repoBrowser || flat || !byId.has(columnParent ?? '')) ? (
						<h1 css={{ margin: 0, fontSize: 16, fontWeight: 650 }}>Files</h1>
					) : view === 'columns' ? (
						// A folder is selected in the columns: name it in the path.
						<WorkspaceBreadcrumbs
							files={files}
							directory={byId.get(columnParent ?? '')}
							orgSlug={orgSlug}
						/>
					) : (
						<WorkspaceBreadcrumbs
							files={files}
							directory={repoBrowser?.opened ?? directory}
							orgSlug={orgSlug}
							itemHref={repoBrowser?.href}
							collection={
								repoBrowser
									? {
											name: 'Apps & Packages',
											href: packagesDirectoryHref(orgSlug),
										}
									: undefined
							}
						/>
					)}
					{repoBrowser?.actions}
					{canCreate(creationParent) && (
						<WorkspaceCreateMenu
							triggerId="files-create-explorer"
							canCreate
							canManageStorage={
								pageData?.canManageStorage && pageData.collaborationEnabled
							}
							orgSlug={orgSlug}
							parentId={creationParent}
							onCreatePageFromTemplate={
								onCreatePageFromTemplate &&
								(() => onCreatePageFromTemplate(creationParent))
							}
							onCreateOfficeFile={
								onCreateOfficeFile &&
								((kind) => onCreateOfficeFile(kind, creationParent))
							}
							onUpload={() => onUpload?.()}
						/>
					)}

					{view === 'list' ? (
						<div
							ref={setTableToolbar}
							css={{
								display: 'flex',
								flex: 1,
								minWidth: 160,
								marginLeft: spacing.sm,
							}}
						/>
					) : (
						<span css={{ flex: 1 }} />
					)}
					{view !== 'list' && (
						<SelectCombobox
							id="workspace-sort"
							compact
							label="Sort workspace"
							hideLabel

							value={sort}
							options={[
								{ id: 'updated', label: 'Recently edited' },
								{ id: 'name', label: 'Name' },
							]}
							onChange={(value) =>
								setSort(value === 'name' ? 'name' : 'updated')
							}
						/>
					)}
					{view === 'icons' && (
						<ThumbnailSizeControl
							size={thumbnailSize}
							onChange={resizeThumbnails}
						/>
					)}
					{storageControls}
					{/* The explorer, which lists Trash, is hidden while browsing. */}
					{trashHref && (
						<Button
							href={trashHref}
							variant="ghost"
							size="xs"
							iconOnly
							aria-label="Trash"
							title="Trash"
						>
							<WorkspaceIcon name="trash" />
						</Button>
					)}
					<WorkspaceViewControls
						view={view}
						changeView={changeView}
						browserRoot={browserRoot}
					/>
				</WorkspaceHeader>

				{repoBrowser?.loadingFolderId && (view !== 'columns' || flat) ? (
					<LoadingIndicator label="Loading repository files" />
				) : repoBrowser?.opened && (view === 'icons' || view === 'list') ? (
					repoBrowser.renderPreview(repoBrowser.opened)
				) : view === 'columns' && !flat ? (
					<WorkspaceFileBrowser
						focusHandoff={focusHandoff}
						renamingId={renamingId}
						onRenameDone={() => {
							const id = renamingId
							setRenamingId(null)
							if (id)
								browserRoot.current
									?.querySelector<HTMLElement>(`[data-browser-item="${id}"]`)
									?.focus({ preventScroll: true })
						}}
						onCommitRename={(id, name) => {
							const item = files.find((file) => file.id === id)
							return item && onCommitRename
								? onCommitRename(item, name)
								: Promise.resolve(false)
						}}
						pointerHover={pointerHover}
						fullPreview={!!pageData || !!repoBrowser}
						systemFolder={repoBrowser ? undefined : packagesFolder}
						loadingFolderId={repoBrowser?.loadingFolderId}
						itemHref={repoBrowser?.href}
						openHref={repoBrowser?.openHref}
						filter={filter}
						files={[...(repoBrowser?.columnFiles ?? files)].sort((a, b) =>
							sort === 'name'
								? compareNaturalText(a.name, b.name)
								: b.updatedAt.localeCompare(a.updatedAt) ||
									compareNaturalText(a.name, b.name),
						)}
						rootId={columnRootId}
						selectionKey={
							finderActive ?? (repoBrowser ? packagesFolder.id : undefined)
						}
						onSelectionChange={onSelectionChange}
						orgSlug={orgSlug}
						onDestinationChange={(id) => {
							if (id === packagesFolder.id) return
							setColumnParent(id)
							onDestinationChange?.(id)
						}}
						emptyFolder={emptyFolder}
						emptyPreview={
							repoBrowser ? undefined : (
								<WorkspaceEmptyPreview
									newFileHref={
										canCreate(creationParent)
											? workspaceNewPageHref(orgSlug, creationParent)
											: undefined
									}
								/>
							)
						}
						renderIcon={(file) => (
							<FileGlyph mediaType={file.mediaType} name={file.name} />
						)}
						renderPreview={(file) =>
							repoBrowser ? (
								repoBrowser.renderPreview(file)
							) : pageData ? (
								<WorkspaceDocumentPanel data={pageData} metadata={file} />
							) : (
								<FileEmbed
									chrome={false}
									metadata={file}
									files={files}
									orgSlug={orgSlug}
									href={href(file.id)}
								/>
							)
						}
					/>
				) : view === 'gallery' && flat && !galleryFiles.length ? (
					<WorkspaceFileStatus message="No matching files." />
				) : view === 'gallery' ? (
					<WorkspaceGallery
						itemHref={repoBrowser?.href}
						emptyFolder={emptyFolder}
						files={galleryFiles}
						orgSlug={orgSlug}
						activeId={galleryActiveId}
						onSelect={onSelectionChange}
						pointerHover={pointerHover}
						renderIcon={(file) => (
							<FileGlyph mediaType={file.mediaType} name={file.name} />
						)}
						renderPreview={(file) =>
							repoBrowser ? (
								repoBrowser.renderPreview(file)
							) : pageData ? (
								<WorkspaceDocumentPanel data={pageData} metadata={file} />
							) : (
								<FileEmbed
									chrome={false}
									metadata={file}
									files={files}
									orgSlug={orgSlug}
									href={href(file.id)}
								/>
							)
						}
					/>
				) : view === 'icons' &&
				  flat &&
				  !visible.length &&
				  (repoBrowser ||
						directory ||
						!'apps & packages'.includes(search.toLowerCase())) ? (
					<WorkspaceFileStatus message="No matching files." />
				) : view === 'icons' ? (
					<WorkspaceIconGrid
						itemHref={repoBrowser?.href}
						emptyFolder={emptyFolder}
						thumbnailSize={thumbnailSize}
						pointerHover={pointerHover}
						includePackages={
							!repoBrowser &&
							!directory &&
							(filter === 'all' || filter === 'folders') &&
							'apps & packages'.includes(search.toLowerCase())
						}
						files={visible}
						orgSlug={orgSlug}
						renderIcon={(file) => (
							<FileGlyph mediaType={file.mediaType} name={file.name} />
						)}
					/>
				) : (
					<RecordTable
						surface="plain"
						toolbarContainer={tableToolbar}
						compactToolbar
						dense
						ariaLabel="Workspace items"
						scrollHeight="100%"
						pointerHover={pointerHover}
						toolbar={
							<RecordTableSearch
								variant="plain"
								label="Search files"
								placeholder="Search files"
								value={tableState.globalFilter}
								onInput={(value) =>
									setTableState((current) => ({
										...current,
										globalFilter: value,
									}))
								}
							/>
						}
						columns={[
							{ key: 'name', label: 'Name', primary: true },
							{ key: 'type', label: 'Type' },
							{ key: 'location', label: 'Location' },
							{ key: 'size', label: 'Size', align: 'end', sortType: 'number' },
							{ key: 'updated', label: 'Modified', sortType: 'number' },
							{ key: 'created', label: 'Created', sortType: 'number' },
							{ key: 'author', label: 'Last edited by' },
							{ key: 'mediaType', label: 'Media type' },
							{
								key: 'versions',
								label: 'Versions',
								align: 'end',
								sortType: 'number',
							},
						]}
						rows={[
							...(!repoBrowser &&
							!directory &&
							'apps & packages'.includes(search.toLowerCase())
								? [
										{
											id: 'system:packages',
											href: packagesDirectoryHref(orgSlug),
											attributes: { 'data-system-directory': 'packages' },
											values: {
												name: 'Apps & Packages',
												type: 'System folder',
												location: 'Workspace',
											},
											cells: {
												name: (
													<span
														css={{
															display: 'flex',
															alignItems: 'center',
															gap: spacing.sm,
														}}
													>
														<FileGlyph
															mediaType={workspaceDirectoryMediaType}
														/>
														Apps &amp; Packages
													</span>
												),
												type: 'System folder',
												location: 'Workspace',
											},
										} satisfies RecordTableRow,
									]
								: []),
							...visible.map((file): RecordTableRow => {
								const revision = file.revisions.find(
									(revision) => revision.id === file.revisionId,
								)
								const bytes =
									file.mediaType === workspaceDirectoryMediaType
										? undefined
										: revision?.bytes
								const location = file.parentId
									? (byId.get(file.parentId)?.name ?? 'Workspace')
									: 'Workspace'
								return {
									id: file.id,
									href: href(file.id),
									attributes: { 'data-workspace-item': file.id },
									values: {
										name: file.name,
										type: typeName(file),
										location,
										size: bytes ?? 0,
										updated: Date.parse(file.updatedAt),
										created: Date.parse(file.createdAt),
										author: revision?.author ?? '',
										mediaType: file.mediaType,
										versions: file.revisionCount ?? file.revisions.length,
									},
									cells: {
										name: (
											<span
												css={{
													display: 'flex',
													alignItems: 'center',
													gap: spacing.sm,
													minWidth: 0,
												}}
											>
												<FileGlyph
													mediaType={file.mediaType}
													name={file.name}
												/>
												<span
													title={file.name}
													css={{
														minWidth: 0,
														overflow: 'hidden',
														textOverflow: 'ellipsis',
														whiteSpace: 'nowrap',
														// The table sizes its columns to their content, so
														// an unbounded name takes the whole width and
														// pushes the other columns out of view.
														'@container (min-width: 621px)': {
															maxWidth: 'min(56ch, 50cqi)',
														},
													}}
												>
													{file.name}
												</span>
											</span>
										),
										type: typeName(file),
										location,
										size:
											bytes === undefined
												? ''
												: bytes < 1024
													? `${bytes} B`
													: bytes < 1048576
														? `${(bytes / 1024).toFixed(1)} KB`
														: `${(bytes / 1048576).toFixed(1)} MB`,
										updated: (
											<time dateTime={file.updatedAt} title={file.updatedAt}>
												{fileDate.format(new Date(file.updatedAt))}
											</time>
										),
										created: (
											<time dateTime={file.createdAt} title={file.createdAt}>
												{fileDate.format(new Date(file.createdAt))}
											</time>
										),
										author: revision?.author ?? '',
										mediaType: file.mediaType,
										versions: file.revisionCount ?? file.revisions.length,
									},
								}
							}),
						]}
						dataControls={{
							scrollMode: 'virtual',
							state: tableState,
							onStateChange: (patch) =>
								setTableState((current) => ({ ...current, ...patch })),
							visibilityKey: 'workspace-files',
							defaultHidden: ['created', 'author', 'mediaType', 'versions'],
						}}
						emptyContent={
							search || tableState.globalFilter ? (
								<WorkspaceFileStatus message="No matching files." />
							) : (
								emptyFolder
							)
						}
					/>
				)}
				{moreFiles}
			</div>
		</div>
	)
}

function WorkspaceDocumentPanel({
	data,
	metadata,
}: {
	data: PageData
	metadata: FileMetadata
}) {
	const { actorKey } = useMatchedPageScope()
	const query = useQuery({
		...filesDocumentQuery(actorKey, {
			orgSlug: data.orgSlug,
			fileId: metadata.id,
			version: metadata.revisionId,
		}),
		// The previous file stays readable until the next one arrives, instead
		// of a blank column behind a loading indicator.
		placeholderData: (previous, previousQuery) =>
			previousQuery?.queryKey[1] === actorKey &&
			previousQuery.queryKey[3].orgSlug === data.orgSlug
				? previous
				: undefined,
		retry: false,
	})
	if (query.isPending) return <LoadingIndicator label="Loading file" />
	if (query.isError || !query.data)
		return (
			<WorkspaceFileStatus
				message="Could not load file."
				action={{ label: 'Try again', run: () => void query.refetch() }}
			/>
		)
	const stale = query.data.file.id !== metadata.id
	const keptCss = stale
		? ({
				display: 'flex',
				flexDirection: 'column',
				flex: 1,
				minWidth: 0,
				minHeight: 0,
			} as const)
		: ({ display: 'contents' } as const)
	return (
		<div
			aria-busy={stale ? 'true' : undefined}
			data-stale-preview={stale ? '' : undefined}
			css={{
				...keptCss,
				...(stale && {
					animation: 'stale-preview-dim 0.2s ease 300ms forwards',
					'@media (prefers-reduced-motion: reduce)': {
						animationDuration: '0s',
					},
				}),
			}}
		>
			{/* Inert, because its buttons would act on a file the reader has left. */}
			<div inert={stale} css={keptCss}>
				<FilesPage
					key={query.data.file.id}
					embedded
					data={{
						...data,
						selected: {
							...query.data,
							file: withLatestFileMetadata(query.data.file, metadata),
						},
					}}
					collapsed={new Set()}
					onToggleBranch={() => {}}
				/>
			</div>
		</div>
	)
}

function FileEmbed({
	orgSlug,
	metadata,
	files,
	initial,
	href,
	chrome = true,
	reference,
	connecting = false,
	canEditSource = false,
}: {
	orgSlug: string
	metadata: FileMetadata
	files: ReadonlyArray<FileMetadata>
	initial?: PageData['embeds'][number]
	href: string
	chrome?: boolean
	reference?: PageFileReference
	connecting?: boolean
	canEditSource?: boolean
}) {
	const { workbookRange, sourceBlockId, workbookFilterView } = reference ?? {}
	const { actorKey } = useMatchedPageScope()
	const element = useRef<HTMLElement>(null)
	const [active, setActive] = useState(false)
	const [unavailableId, setUnavailableId] = useState<string>()
	const latestRevision = useRef<string | undefined>(undefined)
	const accessLost = unavailableId === metadata.id
	useResourceLifetime(() => {
		const node = element.current
		if (!node) return () => {}
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((entry) => entry.isIntersecting)) {
					setActive(true)
					observer.disconnect()
				}
			},
			{ rootMargin: '240px' },
		)
		observer.observe(node)
		return () => observer.disconnect()
	}, [])

	const {
		data: file,
		isError,
		isPending,
		refetch,
	} = useQuery({
		enabled: active,
		...filesEmbedQuery(actorKey, {
			orgSlug,
			fileId: metadata.id,
			version: metadata.revisionId,
			embed: true,
		}),
		initialData: initial,
		retry: false,
	})
	useFileRevisionObserver({
		orgSlug,
		fileId: metadata.id,
		enabled:
			active &&
			(metadata.mediaType === workspaceWorkbookMediaType || !!sourceBlockId),
		onRevision: (revisionId) => {
			latestRevision.current = revisionId
			if (revisionId === (file?.headVersion ?? file?.revisionId)) return
			void refetch().then(({ data }) => {
				// An initial fetch can have started before this notification.
				if (
					data &&
					latestRevision.current === revisionId &&
					(data.headVersion ?? data.revisionId) !== revisionId
				)
					void refetch()
			})
		},
		onUnavailable: () => {
			latestRevision.current = undefined
			setUnavailableId(metadata.id)
		},
	})
	const visible = isError || accessLost ? undefined : file
	return (
		<figure
			ref={element}
			data-workspace-item={metadata.id}
			css={{
				margin: chrome ? '2px 0 8px' : 0,
				border: chrome ? `1px solid ${colors.border}` : 0,
				borderRadius: 7,
				overflow: chrome ? 'hidden' : 'auto',
				display: chrome ? undefined : 'flex',
				flexDirection: 'column',
				flex: chrome ? undefined : 1,
				minHeight: 0,
			}}
		>
			{chrome && (
				<figcaption
					css={{
						padding: `${spacing.sm} ${spacing.sm}`,
						background: colors.background,
						borderBottom: `1px solid ${colors.borderSubtle}`,
					}}
				>
					<SiteLink
						href={pageFileLink(href, reference)}
						css={{
							display: 'inline-flex',
							alignItems: 'center',
							gap: spacing.sm,
							maxWidth: '100%',
							'& > svg': { flexShrink: 0 },
							fontWeight: 600,
							color: colors.text,
							textDecoration: 'none',
						}}
					>
						<FileGlyph mediaType={metadata.mediaType} name={metadata.name} />
						<span
							title={metadata.name}
							css={{
								minWidth: 0,
								overflow: 'hidden',
								textOverflow: 'ellipsis',
								whiteSpace: 'nowrap',
							}}
						>
							{metadata.name}
						</span>
						<WorkspaceIcon name="open" />
					</SiteLink>
				</figcaption>
			)}
			{!visible && !isError && !accessLost && isPending && (
				<LoadingIndicator label="Loading preview" />
			)}
			{accessLost && <WorkspaceFileStatus message="File unavailable." />}
			{!accessLost && isError && (
				<WorkspaceFileStatus
					message="Could not load preview."
					action={{ label: 'Try again', run: () => void refetch() }}
				/>
			)}
			{visible && sourceBlockId ? (
				<SyncedPageBlock
					content={visible.content}
					blockId={sourceBlockId}
					source={
						canEditSource
							? {
									orgSlug,
									connecting,
									fileId: visible.id,
									revisionId:
										visible.headVersion ?? visible.revisionId ?? undefined,
									onSaved: () => void refetch(),
								}
							: undefined
					}
				/>
			) : visible?.mediaType === workspaceWorkbookMediaType ? (
				<WorkspaceWorkbookGrid
					key={visible.id}
					name={visible.name}
					content={visible.content}
					workbookHref={href}
					embedded={chrome}
					rangeLink={workbookRange}
					filterViewId={workbookFilterView}
					sheetLink={parseWorkbookRangeLink(workbookRange)?.sheetId}
					fill={!chrome}
				/>
			) : visible &&
			  (visible.encoding === 'base64' ||
					fileViewerKind(visible.name, visible.mediaType) === 'json' ||
					visible.mediaType === 'image/svg+xml') ? (
				<FileViewer
					orgSlug={orgSlug}
					fileId={visible.id}
					revisionId={visible.revisionId}
					name={visible.name}
					mediaType={visible.mediaType}
					content={visible.encoding === 'base64' ? undefined : visible.content}
					inline={chrome}
				/>
			) : visible && visible.encoding !== 'base64' ? (
				<FilePreview
					key={metadata.id + ':' + (metadata.parentId ?? '')}
					orgSlug={orgSlug}
					content={visible.content}
					mediaType={visible.mediaType}
					inline={chrome}
					fill={!chrome}
					resolveAsset={workspaceHtmlAssetResolver(orgSlug, files, metadata)}
				/>
			) : null}
		</figure>
	)
}

function treeRows(
	files: PageData['files'],
	search: string,
	collapsed: ReadonlySet<string>,
) {
	const names = new Map(files.map((file) => [file.id, file.name]))
	const children = new Map<string | undefined, PageData['files']>()
	for (const file of files) {
		const parent =
			file.parentId && names.has(file.parentId) ? file.parentId : undefined
		const siblings = children.get(parent) ?? []
		siblings.push(file)
		children.set(parent, siblings)
	}
	const rows: Array<{
		file: PageData['files'][number]
		depth: number
		hasChildren: boolean
		location?: string
	}> = []
	function visit(parent: string | undefined, depth: number) {
		const siblings = children.get(parent) ?? []
		for (const file of [...siblings].sort(
			(a, b) =>
				Number(isWorkspaceContainer(b.mediaType)) -
					Number(isWorkspaceContainer(a.mediaType)) ||
				compareNaturalText(a.name, b.name),
		)) {
			if (file.name.toLowerCase().includes(search.toLowerCase()))
				rows.push(
					search
						? {
								// Matches come from any depth, so indenting them by their
								// own depth scatters the list. Name the folder instead.
								file,
								depth: 0,
								hasChildren: false,
								location: parent && names.get(parent),
							}
						: { file, depth, hasChildren: children.has(file.id) },
				)
			if (search || !collapsed.has(file.id)) visit(file.id, depth + 1)
		}
	}
	visit(undefined, 0)
	return rows
}

function workspaceHtmlAssetResolver(
	orgSlug: string,
	files: ReadonlyArray<FileMetadata>,
	file: FileMetadata,
): HtmlPreviewAssetResolver {
	return async (path) => {
		const target = resolveFolderPreviewFile(files, file.parentId, path)
		return target
			? readHtmlPreviewAsset(fileAssetUrl(orgSlug, target.id), 'same-origin')
			: readHtmlPreviewAsset(
					fileAssetUrl(orgSlug, file.id) +
						'?relative=' +
						encodeURIComponent(path),
					'same-origin',
				)
	}
}

function FilePreview({
	orgSlug,
	content,
	mediaType,
	inline = false,
	fill = false,
	resolveAsset,
}: {
	content: string
	mediaType: FileMetadata['mediaType']
	orgSlug: string
	inline?: boolean
	fill?: boolean
	resolveAsset?: HtmlPreviewAssetResolver
}) {
	if (mediaType === workspacePageMediaType)
		return (
			<Suspense fallback={<LoadingIndicator label="Loading page" />}>
				<WorkspacePageEditor
					content={content}
					files={[]}
					renderFile={(id, reference) => (
						<SiteLink
							href={pageFileLink(`/@${orgSlug}/-/files?file=${id}`, reference)}
						>
							Open file ↗
						</SiteLink>
					)}
				/>
			</Suspense>
		)
	if (mediaType === 'text/csv')
		return <CsvPreview content={content} fill={fill} />
	if (
		(mediaType === 'text/markdown' ||
			mediaType === 'text/plain' ||
			mediaType === 'text/html') &&
		!content.trim()
	)
		return <WorkspaceFileStatus message="This file is empty." />
	if (mediaType === 'text/html')
		return (
			<HtmlPreview
				content={content}
				orgSlug={orgSlug}
				inline={inline}
				fill={fill}
				resolveAsset={resolveAsset}
			/>
		)
	return (
		<article
			css={{
				minHeight: inline ? undefined : '38vh',
				padding:
					mediaType === 'text/markdown'
						? '20px clamp(16px, 4vw, 32px)'
						: inline
							? '10px 14px'
							: '16px 20px',
				maxWidth: workspaceProse.width,
				marginInline: 'auto',
				width: '100%',
				boxSizing: 'border-box',
				fontSize: typography.fontSize.sm,
				lineHeight: 1.65,
				'& h1, & h2, & h3': { lineHeight: 1.25, letterSpacing: '-0.02em' },
				overflowWrap: 'anywhere',
				'& pre': { whiteSpace: 'pre-wrap' },
				...(mediaType === 'text/markdown' ? workspaceMarkdownCss : {}),
			}}
		>
			{mediaType === 'text/markdown' ? (
				<Suspense fallback={<LoadingIndicator label="Loading preview…" />}>
					<MarkdownPreview content={content} />
				</Suspense>
			) : (
				<pre
					css={{
						margin: 0,
						whiteSpace: 'pre-wrap',
						fontFamily: typography.fontFamilyMono,
					}}
				>
					{content}
				</pre>
			)}
		</article>
	)
}
