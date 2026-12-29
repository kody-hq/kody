import { useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { isWorkbookRangeLink } from '#universal/workbook-range-link.ts'
import { parseUuid } from '#universal/uuid.ts'
import { fileDocumentHead } from '#universal/document-head.ts'
import { workspaceDirectoryMediaType } from '#universal/workspace-media-types.ts'
import type { loadFilesPage } from '#start/server/files'
import { loadPageQuery, usePageQuery } from '../page-query.ts'
import { filesPageQuery } from '../files-query.ts'
import { FilesPage } from '../pages/files.tsx'
import { FilesExperiment } from '../pages/files-experiment.tsx'
import { documentHead } from '../components/document-head.ts'
import type { PageHeadSelectionProps } from '../components/page-head.tsx'
import {
	useFileBrowserPreferences,
	workspaceBrowserSelection,
} from '../components/use-file-browser-preferences.ts'
export const Route = createFileRoute('/_app/@{$orgSlug}_/-/files')({
	validateSearch: (
		search: Record<string, unknown>,
	): {
		file?: string
		storage?: 'complete' | 'cancelled'
		filterView?: string
		workbookRange?: string
		workbookSheet?: string
		active?: string
		collection?: 'packages'
		repo?: string
		repoPath?: string
		repoOpen?: boolean
		trash?: boolean
		new?: boolean
		page?: boolean
		folder?: boolean
		parent?: string
	} => {
		if (search.storage === 'complete' || search.storage === 'cancelled')
			return { storage: search.storage }
		if (search.collection === 'packages')
			return {
				collection: 'packages',
				repo: typeof search.repo === 'string' ? search.repo : undefined,
				repoPath:
					typeof search.repoPath === 'string' ? search.repoPath : undefined,
				repoOpen:
					search.repoOpen === true || search.repoOpen === 'true' || undefined,
			}
		const active = search.active === 'root' ? 'root' : parseUuid(search.active)
		const file = parseUuid(search.file)
		return file
			? {
					file,
					active,
					filterView: parseUuid(search.filterView),
					workbookSheet: parseUuid(search.workbookSheet),
					workbookRange: isWorkbookRangeLink(search.workbookRange)
						? search.workbookRange
						: undefined,
				}
			: search.trash === '1' || search.trash === true
				? { trash: true }
				: search.new === 'folder' ||
					  (search.new === true && search.folder === true)
					? {
							new: true,
							folder: true,
							parent: parseUuid(search.parent),
						}
					: search.new === 'page' ||
						  (search.new === true && search.page === true)
						? {
								new: true,
								page: true,
								parent: parseUuid(search.parent),
							}
						: search.new === '1' || search.new === true
							? {
									new: true,
									parent: parseUuid(search.parent),
								}
							: // A damaged `file` would otherwise reach the loader unvalidated.
								{ active, file: undefined }
	},
	loaderDeps: ({ search }) => ({
		fileId: search.file,
		newPage: search.new === true && search.page === true,
		includeTrash: search.trash ? (true as const) : undefined,
	}),
	beforeLoad: ({ context, params, search }) => {
		const pageQueryInput = {
			orgSlug: params.orgSlug,
			fileId: search.file,
			focusId: search.parent,
			includeTrash: search.trash ? (true as const) : undefined,
		}
		return {
			pageQueryInput,
			pageHeadQueryKey: [
				...filesPageQuery(context.actorKey, pageQueryInput).queryKey,
			],
		}
	},
	staticData: {
		sessionVerification: 'page-data',
		workspaceSwitch: { section: 'files' },
		navigation: { rail: 'workspace', item: 'files' },
		orgScope: { section: 'files' },
		presentationSearchKeys: ['active'],
		pageHeadSelection: FilesPageHead,
	},
	shouldReload: ({ context }) => !context.inPlaceNavigation,
	loader: async ({ context, preload, deps }) => {
		const routeData = await loadPageQuery(
			context.queryClient,
			filesPageQuery(context.actorKey, context.pageQueryInput),
			preload,
		)
		return {
			...routeData,
			...(deps.newPage && {
				newPageDraft: {
					fileId: crypto.randomUUID(),
					blockId: crypto.randomUUID(),
				},
			}),
		}
	},
	head: ({ loaderData }) => documentHead(loaderData?.head),
	component: Page,
})
function FilesPageHead({
	queryClient,
	queryKey,
	children,
}: PageHeadSelectionProps) {
	const { active } = Route.useSearch()
	const { sidebarPreferences } = Route.useRouteContext()
	const { view } = useFileBrowserPreferences(sidebarPreferences)
	const data =
		queryClient.getQueryData<Awaited<ReturnType<typeof loadFilesPage>>>(
			queryKey,
		)
	if (data && !data.enabled) return children()
	const opened = data?.selected?.file
	if (opened && opened.mediaType !== workspaceDirectoryMediaType)
		return children()
	const { selectedId } = workspaceBrowserSelection(view, opened?.id, active)
	return children(
		fileDocumentHead(
			selectedId === opened?.id
				? opened?.name
				: data?.files.find((file) => file.id === selectedId)?.name,
			'Files',
		),
	)
}
function Page() {
	const { actorKey, pageQueryInput } = Route.useRouteContext()
	const data = usePageQuery({
		...filesPageQuery(actorKey, pageQueryInput),
		refetchOnMount: false,
	}).data
	if (!data.enabled) return <FilesExperiment />
	return <EnabledFiles data={data} />
}
function EnabledFiles({
	data,
}: {
	data: Extract<Awaited<ReturnType<typeof loadFilesPage>>, { enabled: true }>
}) {
	const { orgSlug } = Route.useParams()
	const { newPageDraft } = Route.useLoaderData()
	const navigate = Route.useNavigate()
	const {
		file,
		filterView,
		workbookRange,
		workbookSheet,
		active,
		collection,
		repo,
		repoPath,
		repoOpen,
		new: isNew,
		page,
		folder,
		parent,
		trash,
		storage,
	} = Route.useSearch()
	const byId = new Map(data.files.map((item) => [item.id, item]))
	const ancestors: Array<string> = []
	const seen = new Set<string>()
	let next = file ? byId.get(file)?.parentId : isNew ? parent : undefined
	while (next && !seen.has(next)) {
		seen.add(next)
		ancestors.push(next)
		next = byId.get(next)?.parentId
	}
	const navigation = JSON.stringify([
		orgSlug,
		collection,
		file,
		isNew,
		parent,
		trash,
		ancestors,
	])
	const [tree, setTree] = useState<{
		navigation: string
		orgSlug: string
		collapsed: ReadonlySet<string>
	}>(() => ({
		navigation,
		orgSlug,
		collapsed: new Set(collection === 'packages' ? [] : ['system:packages']),
	}))
	let collapsed = tree.collapsed
	if (tree.navigation !== navigation) {
		const revealed = new Set(
			tree.orgSlug === orgSlug ? tree.collapsed : ['system:packages'],
		)
		for (const id of ancestors) revealed.delete(id)
		if (collection === 'packages') revealed.delete('system:packages')
		collapsed = revealed
		setTree({ navigation, orgSlug, collapsed: revealed })
	}
	function toggleBranch(id: string) {
		setTree((previous) => {
			const next = new Set(previous.collapsed)
			if (!next.delete(id)) next.add(id)
			return { ...previous, collapsed: next }
		})
	}

	return (
		<FilesPage
			// A file that was unavailable and now opens starts from a fresh page:
			// the page reads its file once, when it mounts.
			key={
				(file && data.unavailable ? file + ':unavailable' : file) ??
				(isNew ? `new:${page}:${folder}:${parent}` : trash ? 'trash' : 'index')
			}
			finderActive={active}
			storageReturn={storage}
			onDismissStorageReturn={() => {
				void navigate({ search: {}, replace: true, resetScroll: false })
			}}
			workbookFilterView={filterView}
			workbookRange={workbookRange}
			workbookSheet={workbookSheet}
			onFinderSelectionChange={(id) => {
				void navigate({
					search: (previous) => ({ ...previous, active: id ?? 'root' }),
					resetScroll: false,
				})
			}}
			data={data}
			initialCreating={isNew}
			initialPage={page ? newPageDraft : undefined}
			initialDirectory={folder}
			showTrash={trash}
			showPackages={collection === 'packages'}
			repo={repo}
			repoPath={repoPath}
			repoOpen={repoOpen}
			parentId={parent}
			collapsed={collapsed}
			onToggleBranch={toggleBranch}
		/>
	)
}
