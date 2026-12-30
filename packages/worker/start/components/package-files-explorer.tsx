/** @jsxImportSource @emotion/react */
import { BackLink } from './back-link.tsx'
import { appHotkeys } from '../commands/hotkeys.ts'
import { ShortcutContext } from '../commands/shortcut-context.tsx'
import { Button } from './button.tsx'
import { Menu, MenuCheckboxItem, MenuContent, MenuTrigger } from './menu.tsx'
import { useHotkeys } from '@tanstack/react-hotkeys'
import { useRouter } from '@tanstack/react-router'
import { WorkspaceBreadcrumbs } from '../pages/workspace-breadcrumbs.tsx'
import { WorkspaceEmptyPreview } from '../pages/workspace-empty-folder.tsx'
import { WorkspaceFileBrowser } from '../pages/workspace-file-browser.tsx'
import { detectFileMediaType } from '#universal/file-viewers.ts'
import { FileGlyph } from './file-glyph.tsx'
import { workspaceDirectoryMediaType } from '#universal/workspace-page.ts'
import { SkillReadAcknowledgement } from './skill-read-acknowledgement.tsx'
import type { CSSObject } from '@emotion/react'
import {
	type ReactNode,
	useId,
	useCallback,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
	Fragment,
} from 'react'
import { LoadingIndicator } from './loading-indicator.tsx'
import { SiteLink } from './site-link.tsx'
import { withInstallOrg } from '#universal/community-search.ts'

import { Tooltip } from './tooltip.tsx'
import { SelectCombobox } from './select-combobox.tsx'
import { CopyTextButton } from './copy-text-button.tsx'

import { matchesSearchQuery } from '#client/search-filter.ts'
import { renderMarkdownNodes } from './markdown-view.tsx'
import { renderHighlightedCode } from './syntax-highlight.tsx'
import { plainHighlightedCode } from '#universal/highlighted-code.ts'
import {
	isPackageFilesMediaKind,
	packageFileBaseName,
	packageFileKindLabel,
} from '#universal/package-file-media.ts'
import {
	joinPackageFilesPath,
	packageFileLanguageLabel,
} from '#universal/package-files.ts'
import { directoryOfPackageFilePath } from '#universal/package-readme-images.ts'
import { usePackageInstall } from '../use-package-install.ts'
import { renderInstallStrip } from './community-detail-sections.tsx'
import { PackageInstallContext } from './package-title-actions.tsx'
import { PackageRepoTabPanel, PackageRepoHeader } from './package-repo-nav.tsx'
import { renderIcon } from './icon.tsx'
import type { PackageFilesLoaderData } from '#universal/loader-data.ts'
import {
	breakpoints,
	colors,
	mq,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import {
	getControlCornerCss,
	packageDetailPageCss,
	proseCss,
} from '#universal/styles/style-primitives.ts'
import { Input } from './input.tsx'

function formatBytes(bytes: number) {
	if (bytes < 1024) return `${bytes} B`
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function fileByteLength(data: PackageFilesLoaderData) {
	if (typeof data.contentByteLength === 'number') return data.contentByteLength
	if (data.content) return new TextEncoder().encode(data.content).byteLength
	return 0
}

declare module '@tanstack/history' {
	// oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging
	interface HistoryState {
		fileColumnNavigation?: boolean
	}
}

function countLines(value: string) {
	return value.replace(/\n$/, '').split('\n').length
}

export function PackageFilesExplorer(props: {
	data: PackageFilesLoaderData
	busy?: boolean
	hideExplorer?: boolean
	embedded?: boolean
	fillHeight?: boolean
	fileHref?: (path: string) => string
}) {
	const install = usePackageInstall(props.data.repoActions?.fork ?? null)
	return (
		<PackageInstallContext.Provider value={install.context}>
			{props.data.skillRead ? (
				<SkillReadAcknowledgement
					identity={`${props.data.contentPath}:${props.data.viewedCommit}`}
					{...props.data.skillRead}
				/>
			) : null}
			<PackageFilesExplorerContent
				{...props}
				installOrg={install.org}
				installStrip={props.embedded ? undefined : renderInstallStrip(install)}
			/>
		</PackageInstallContext.Provider>
	)
}

function PackageFilesExplorerContent({
	data,
	busy,
	installStrip,
	installOrg,
	embedded,
	hideExplorer,
	fillHeight,
	fileHref,
}: {
	data: PackageFilesLoaderData
	busy?: boolean
	hideExplorer?: boolean
	embedded?: boolean
	fillHeight?: boolean
	fileHref?: (path: string) => string
	installStrip?: ReactNode
	installOrg: string | null
}) {
	const router = useRouter()
	const [pointerHover, setPointerHover] = useState(true)
	const [query, setQuery] = useState('')
	const [openedFor, setOpenedFor] = useState(data.selectedPath)
	const explorer = useRef<HTMLDivElement>(null)
	const columns = useRef<HTMLDivElement>(null)
	const fileView = useRef<HTMLElement>(null)
	const viewToggle = useRef<HTMLButtonElement>(null)
	const [wrapLines, setWrapLines] = useState(false)
	const [fullPath, setFullPath] = useState<string | null>(null)
	if (openedFor !== data.selectedPath) {
		setOpenedFor(data.selectedPath)
		if (fullPath !== data.selectedPath) setFullPath(null)
		setQuery('')
	}
	const canOpen =
		!hideExplorer && data.kind === 'file' && Boolean(data.selectedPath)
	// A phone has no room for the columns beside a file, so a selected file
	// takes the whole width there and the breadcrumb leads back to the tree.
	const phone = usePhoneWidth()
	const fullView = canOpen && (phone || fullPath === data.selectedPath)
	const wasFullView = useRef(false)

	// The explorer stays mounted while the preview comes and goes, so it owns
	// focus handoff between the file view and the columns.
	const explorerRef = useCallback(
		(node: HTMLDivElement | null) => {
			explorer.current = node
			if (!node || wasFullView.current === fullView) return
			wasFullView.current = fullView
			if (fullView) {
				// A phone opens the file by itself, so a fresh page load has no
				// focus to hand over and would only show a focus ring.
				if (
					fullPath === data.selectedPath ||
					columns.current?.contains(document.activeElement)
				)
					fileView.current?.focus({ preventScroll: true })
				return
			}
			const frame = requestAnimationFrame(() => {
				const selected = columns.current?.querySelector<HTMLElement>(
					`[data-browser-item="${CSS.escape(data.selectedPath)}"]`,
				)
				const target = selected ?? viewToggle.current
				target?.focus({ preventScroll: true })
			})
			return () => cancelAnimationFrame(frame)
		},
		[data.selectedPath, fullPath, fullView],
	)

	useHotkeys(
		[
			{
				hotkey: appHotkeys['files.open'],
				callback: (event) => {
					const item = (event.target as Element).closest<HTMLElement>(
						'[data-browser-item]',
					)
					if (
						!canOpen ||
						fullView ||
						(item && item.dataset.browserItem !== data.selectedPath)
					)
						return
					event.preventDefault()
					setFullPath(data.selectedPath)
				},
			},
			{
				hotkey: appHotkeys['files.parent'],
				callback: (event) => {
					if (
						!fullView ||
						explorer.current?.querySelector('[popover]:popover-open')
					)
						return
					event.preventDefault()
					setFullPath(null)
					// Closing the full view alone would reopen it on a phone.
					if (phone) {
						const href = hrefForFile(
							directoryOfPackageFilePath(data.selectedPath),
						)
						if (href !== '#') void router.navigate({ href, resetScroll: false })
					}
				},
			},
		],
		{ target: explorer, preventDefault: false },
	)

	const entries = useMemo(() => {
		const byPath = new Map<
			string,
			{ id: string; parentId?: string; name: string; mediaType: string }
		>()
		const directories = new Set(
			data.children
				.filter((child) => child.kind === 'directory')
				.map((child) => child.path),
		)
		const paths = new Set([
			...data.paths,
			...data.children.map((child) => child.path),
		])
		for (const path of paths) {
			let parent = directoryOfPackageFilePath(path)
			while (parent) {
				directories.add(parent)
				parent = directoryOfPackageFilePath(parent)
			}
		}
		for (const path of new Set([...paths, ...directories])) {
			const slash = path.lastIndexOf('/')
			byPath.set(path, {
				id: path,
				parentId: slash < 0 ? undefined : path.slice(0, slash),
				name: path.slice(slash + 1),
				mediaType: directories.has(path)
					? workspaceDirectoryMediaType
					: detectFileMediaType(path, ''),
			})
		}
		return [...byPath.values()].sort(
			(a, b) =>
				Number(b.mediaType === workspaceDirectoryMediaType) -
					Number(a.mediaType === workspaceDirectoryMediaType) ||
				a.name.localeCompare(b.name),
		)
	}, [data.children, data.paths])
	const hrefForFile =
		fileHref ??
		((path: string) =>
			withInstallOrg(
				joinPackageFilesPath(data.filesBasePath, path),
				installOrg,
			))

	const Panel = embedded ? Fragment : PackageRepoTabPanel
	const showRepoChrome = Boolean(data.username && data.kodyId)

	const preview = (
		<section
			css={fullView || hideExplorer ? contentCss : { minWidth: 0 }}
			aria-label="Selected file"
			ref={fileView}
			tabIndex={fullView ? -1 : undefined}
			data-file-column-browser={fullView ? true : undefined}
		>
			<div
				key={data.contentPath ?? data.selectedPath}
				ref={resetPreviewScroll}
				css={{ display: 'contents' }}
			>
				<FileContent
					data={data}
					fileHref={hrefForFile}
					wrapLines={wrapLines}
					onWrapLinesChange={setWrapLines}
					fullBreadcrumbs={
						fullView ? (
							<WorkspaceBreadcrumbs
								files={entries}
								directory={entries.find(
									(entry) => entry.id === data.selectedPath,
								)}
								orgSlug={data.username ?? ''}
								rootHref={hrefForFile('')}
								itemHref={hrefForFile}
							/>
						) : undefined
					}
					viewAction={
						canOpen && !fullView ? (
							<Button
								ref={viewToggle}
								type="button"
								variant="secondary"
								css={[rawLinkCss, openButtonCss]}
								onClick={() => setFullPath(data.selectedPath)}
							>
								Open
							</Button>
						) : undefined
					}
				/>
			</div>
		</section>
	)

	return (
		<article
			css={
				embedded
					? {
							minWidth: 0,
							minHeight: 0,
							display: 'flex',
							flexDirection: 'column',
							flex: 1,
						}
					: articleCss
			}
			data-testid="package-files"
			// The previous file stays on screen while the next one loads, so
			// assistive tech is told the region is mid-update.
			aria-busy={busy ? 'true' : undefined}
		>
			{embedded ? null : showRepoChrome && data.username && data.kodyId ? (
				<PackageRepoHeader
					username={data.username}
					kodyId={data.kodyId}
					isPrivate={data.isPrivate ?? false}
					isListed={data.isListed === true}
					hasPackage={data.hasPackage}
					viewerIsOwner={data.viewerIsOwner ?? false}
					viewerCanManage={data.viewerCanManage ?? false}
					viewerCanManageAccess={data.viewerCanManageAccess}
					viewerCanSeeConnectedPeople={data.viewerCanSeeConnectedPeople}
					openMergeRequestCount={data.openMergeRequestCount}
					active="files"
					repoActions={data.repoActions ?? null}
					filesHref={data.filesBasePath}
					installOrg={installOrg}
					description={data.description}
					ownerProfilePublic={data.ownerProfilePublic}
					iconUrl={data.iconUrl ?? null}
				/>
			) : (
				<>
					<BackLink href={withInstallOrg(data.backHref, installOrg)}>
						{data.backLabel}
					</BackLink>
					<header css={headCss}>
						<h1 css={titleCss}>{data.title}</h1>
					</header>
				</>
			)}
			<Panel>
				{installStrip}
				<div
					ref={explorerRef}
					css={[
						layoutCss,
						embedded && { marginTop: 0 },
						fillHeight && { flex: 1, minHeight: 0 },
					]}
				>
					<ShortcutContext id="files" />
					{!hideExplorer && (
						<div
							ref={columns}
							role="region"
							aria-label="Files"
							inert={fullView}
							css={[
								treeCss,
								fullView && {
									position: 'absolute',
									insetInline: 0,
									visibility: 'hidden',
								},
							]}
						>
							<div css={treeHeadCss}>
								<h2 css={treeHeadingCss}>Files</h2>
								{entries.length > 0 && (
									<div css={filterFieldCss}>
										<span css={filterIconCss}>{searchIcon()}</span>
										<Input
											type="text"
											role="searchbox"
											inputMode="search"
											autoComplete="off"
											placeholder="Go to file"
											aria-label="Filter files"
											css={filterInputCss}
											value={query}
											onChange={(event) => setQuery(event.currentTarget.value)}
										/>
									</div>
								)}
							</div>
							{query.trim() ? (
								<div css={treeScrollCss}>
									{renderMatches(data, query, hrefForFile)}
								</div>
							) : entries.length ? (
								<div
									css={{ display: 'flex', height: 'max(24rem, 58dvh)' }}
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
								>
									<WorkspaceFileBrowser
										files={entries}
										rootId={data.selectedPath || undefined}
										selectionKey={data.selectedPath}
										orgSlug={data.username ?? ''}
										itemHref={hrefForFile}
										rootLabel="Package root"
										onOpen={(file) => {
											if (file.mediaType !== workspaceDirectoryMediaType)
												setFullPath(file.id)
										}}
										fullPreview
										emptyPreview={
											fullView ? undefined : <WorkspaceEmptyPreview />
										}
										renderPreview={
											fullView
												? undefined
												: (file) =>
														file.id === data.selectedPath ||
														data.kind === 'file' ? (
															// The previous file stays readable until the
															// next one arrives, instead of a blank column.
															// The wrapper is always present so the kept file
															// keeps its scroll position and view state.
															<div
																{...(file.id === data.selectedPath
																	? {}
																	: {
																			'aria-busy': 'true',
																			'data-stale-preview': '',
																			// Its buttons would act on a file the
																			// reader has left.
																			inert: true,
																		})}
																css={
																	file.id === data.selectedPath
																		? { display: 'contents' }
																		: stalePreviewCss
																}
															>
																{preview}
															</div>
														) : (
															<LoadingIndicator label="Loading file" />
														)
										}
										pointerHover={pointerHover}
										onSelectionChange={(path) => {
											const href = hrefForFile(path ?? '')
											if (href !== '#')
												void router.navigate({
													href,
													resetScroll: false,
													state: { fileColumnNavigation: true },
												})
										}}
										renderIcon={(file) => (
											<FileGlyph mediaType={file.mediaType} name={file.name} />
										)}
									/>
								</div>
							) : (
								<p css={emptyCss}>
									{data.hasPackage === false
										? data.viewerCanManage
											? 'No files yet. Push a commit to add some.'
											: 'No files yet.'
										: 'No published files.'}
								</p>
							)}
						</div>
					)}
					{(fullView ||
						hideExplorer ||
						(query.trim() && data.kind === 'file')) &&
						preview}
				</div>
			</Panel>
		</article>
	)
}

const phoneQuery = `(max-width: ${breakpoints.mobile})`

function subscribePhoneWidth(listener: () => void) {
	const media = window.matchMedia(phoneQuery)
	media.addEventListener('change', listener)
	return () => media.removeEventListener('change', listener)
}

/**
 * The server renders the columns: the full view's path measures itself in
 * the browser, so it cannot be rendered ahead of time.
 */
function usePhoneWidth() {
	return useSyncExternalStore(
		subscribePhoneWidth,
		() => window.matchMedia(phoneQuery).matches,
		() => false,
	)
}

/** A new file starts at its first line, even when the preview column was reused. */
function resetPreviewScroll(node: HTMLElement | null) {
	node?.closest('[data-workspace-item]')?.scrollTo({ top: 0, left: 0 })
}

const stalePreviewCss: CSSObject = {
	display: 'flex',
	flexDirection: 'column',
	flex: 1,
	minWidth: 0,
	minHeight: 0,
	animation: 'stale-preview-dim 0.2s ease 300ms forwards',
	'@media (prefers-reduced-motion: reduce)': { animationDuration: '0s' },
}

const maxFilterMatches = 100

function renderMatches(
	data: PackageFilesLoaderData,
	query: string,
	fileHref: (path: string) => string,
): ReactNode {
	const matches = data.paths.filter((path) => matchesSearchQuery(query, [path]))
	if (matches.length === 0) {
		return <p css={emptyCss}>No file matches that filter.</p>
	}
	const overflow = matches.length - maxFilterMatches
	return (
		<ul css={treeListCss}>
			{matches.slice(0, maxFilterMatches).map((path) => {
				const slash = path.lastIndexOf('/')
				const name = slash === -1 ? path : path.slice(slash + 1)
				const directory = slash === -1 ? '' : path.slice(0, slash)
				return (
					<li key={path}>
						<SiteLink
							href={fileHref(path)}
							resetScroll={false}
							aria-current={data.selectedPath === path ? 'page' : undefined}
							css={data.selectedPath === path ? rowCurrentCss : rowCss}
						>
							<span css={rowIconCss}>
								<FileGlyph
									mediaType={detectFileMediaType(path, '')}
									name={name}
								/>
							</span>
							<span css={rowNameCss}>{name}</span>
							{directory ? <span css={rowMetaCss}>{directory}</span> : null}
						</SiteLink>
					</li>
				)
			})}
			{overflow > 0 ? (
				<li>
					<p css={emptyCss}>…and {overflow} more. Keep typing to narrow.</p>
				</li>
			) : null}
		</ul>
	)
}

function FileContent({
	data,
	fileHref,
	viewAction,
	fullBreadcrumbs,
	wrapLines,
	onWrapLinesChange,
}: {
	data: PackageFilesLoaderData
	fileHref: (path: string) => string
	viewAction?: ReactNode
	fullBreadcrumbs?: ReactNode
	wrapLines: boolean
	onWrapLinesChange: (value: boolean) => void
}): ReactNode {
	const [raw, setRaw] = useState(false)
	const displayId = useId()

	if (data.kind === 'directory' && !data.content) {
		return (
			<div>
				<div
					css={[
						contentToolbarCss,
						{ padding: `${spacing.sm} ${spacing.sm}`, flexShrink: 0 },
					]}
				>
					<div css={contentHeadingWrapCss}>
						<span css={headingIconCss}>
							<FileGlyph mediaType={workspaceDirectoryMediaType} />
						</span>
						<h2 css={contentHeadingCss}>
							{data.selectedPath ? data.selectedPath : 'Package root'}
						</h2>
					</div>
				</div>
				{data.children.length === 0 ? (
					<p css={emptyCss}>This folder is empty.</p>
				) : (
					<ul css={dirListCss}>
						{data.children.map((child) => (
							<li key={child.path}>
								<SiteLink href={fileHref(child.path)} css={dirLinkCss}>
									<span css={rowIconCss}>
										<FileGlyph
											mediaType={
												child.kind === 'directory'
													? workspaceDirectoryMediaType
													: detectFileMediaType(child.path, '')
											}
											name={child.name}
										/>
									</span>
									<span css={rowNameCss}>{child.name}</span>
								</SiteLink>
							</li>
						))}
					</ul>
				)}
			</div>
		)
	}

	const heading = data.contentPath ?? data.selectedPath
	const body = data.content ?? ''
	const kindLabel =
		packageFileKindLabel(data.contentPath, data.contentKind) ||
		packageFileLanguageLabel(data.contentPath)
	const byteLength = fileByteLength(data)
	const showTextMeta =
		Boolean(body) && !isPackageFilesMediaKind(data.contentKind)
	const canCopy =
		Boolean(body) &&
		data.contentKind !== 'binary' &&
		!isPackageFilesMediaKind(data.contentKind)
	const canWrap =
		raw ||
		data.contentKind === 'code' ||
		data.contentKind === 'text' ||
		data.contentKind === null
	return (
		<div
			css={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 }}
		>
			<div
				css={[
					contentToolbarCss,
					{ padding: `${spacing.sm} ${spacing.sm}`, flexShrink: 0 },
				]}
			>
				{viewAction}
				<div
					css={[
						contentHeadingWrapCss,
						Boolean(fullBreadcrumbs) && {
							flex: '1 1 22rem',
							alignItems: 'baseline',
							// The path keeps room for a toolbar in its own row. Here the
							// toolbar sits outside this box, so the name gets all of it.
							[mq.mobile]: { '& > nav': { maxWidth: '100%' } },
						},
					]}
				>
					{fullBreadcrumbs ? (
						fullBreadcrumbs
					) : (
						<>
							<span css={headingIconCss}>
								<FileGlyph
									mediaType={detectFileMediaType(heading, '')}
									name={heading}
								/>
							</span>
							<h2 css={contentHeadingCss} title={heading}>
								{packageFileBaseName(heading)}
							</h2>
						</>
					)}
					{byteLength > 0 || kindLabel ? (
						<span css={contentMetaCss}>
							{showTextMeta ? `${countLines(body)} lines · ` : ''}
							{byteLength > 0 ? formatBytes(byteLength) : ''}
							{kindLabel ? `${byteLength > 0 ? ' · ' : ''}${kindLabel}` : ''}
						</span>
					) : null}
				</div>
				<div css={{ display: 'flex', gap: spacing.xs }}>
					{data.contentKind === 'markdown' ? (
						<div
							css={{
								// Sized by its label: the control text is larger on touch,
								// so a fixed width put the caret over the word.
								width: 'max-content',
								flexShrink: 0,
								'& button[data-field-ring]': {
									borderColor: 'transparent',
									backgroundColor: 'transparent',
									boxShadow: 'none',
								},
							}}
						>
							<SelectCombobox
								id={displayId}
								label="File display"

								minListWidth={144}
								hideLabel
								value={raw ? 'raw' : 'formatted'}
								options={[
									{ id: 'formatted', label: 'Formatted' },
									{ id: 'raw', label: 'Raw' },
								]}
								onChange={(value) => setRaw(value === 'raw')}
							/>
						</div>
					) : null}
					{(data.rawHref || canCopy) && (
						<div
							css={[contentActionsCss, { border: 0 }]}
							role="group"
							aria-label="File actions"
						>
							{data.rawHref ? (
								<Button
									href={data.rawHref}
									download={
										new URL(data.rawHref, 'https://kody.local').protocol ===
										'data:'
											? packageFileBaseName(heading)
											: undefined
									}
									data-testid="package-files-raw-link"
									aria-label={`View raw ${heading}`}
									aria-describedby="package-files-raw-tooltip"
									variant="secondary"
									reloadDocument
									css={rawLinkCss}
								>
									{renderIcon('arrow-up-right', { size: '14' })}
									<Tooltip
										id="package-files-raw-tooltip"
										side="bottom"
										align="end"
									>
										Open raw file
									</Tooltip>
								</Button>
							) : null}
							{canCopy ? (
								<CopyTextButton
									iconOnly
									title=""
									value={body}
									idleLabel="Copy"
									variant="ghost"
									size="sm"
									ariaLabel={`Copy ${heading}`}
									tooltip={{
										id: 'package-files-copy-tooltip',
										align: 'end',
										text: 'Copy source',
									}}
								/>
							) : null}
						</div>
					)}
					{canWrap && (
						<Menu>
							<MenuTrigger
								render={<Button variant="ghost" size="sm" iconOnly />}
								type="button"
								aria-label="Preview options"
								title="Preview options"
							>
								{renderIcon('dots-horizontal', { size: '16px' })}
							</MenuTrigger>
							<MenuContent align="end" aria-label="Preview options">
								<MenuCheckboxItem
									checked={wrapLines}
									onCheckedChange={onWrapLinesChange}
								>
									Wrap lines
								</MenuCheckboxItem>
							</MenuContent>
						</Menu>
					)}
				</div>
			</div>
			<div css={{ overflow: 'auto', minWidth: 0, minHeight: 0, flex: 1 }}>
				{renderFilePreview(
					raw ? { ...data, contentKind: 'code' } : data,
					heading,
					data.contentKind === 'markdown' && !raw
						? body.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '')
						: body,
					wrapLines,
				)}
			</div>
		</div>
	)
}

function renderFilePreview(
	data: PackageFilesLoaderData,
	heading: string,
	body: string,
	wrapLines: boolean,
): ReactNode {
	const contentKind = data.contentKind
	switch (contentKind) {
		case 'markdown':
			return (
				<div css={markdownCss} data-testid="package-files-markdown">
					{renderMarkdownNodes(body, {
						fences: data.contentFences,
						imageBaseHref: data.imageBaseHref ?? undefined,
						imageFromDirectory: directoryOfPackageFilePath(data.contentPath),
					})}
				</div>
			)
		case 'image': {
			if (!data.mediaHref) {
				throw new Error(`Image preview is missing a raw href for ${heading}.`)
			}
			const name = packageFileBaseName(heading)
			return (
				<div css={mediaPreviewCss} data-testid="package-files-image">
					{/* SVG is XSS-sensitive: preview only via <img src> to the
					    allowlisted /raw/ route. Never inject SVG markup. */}
					<img src={data.mediaHref} alt={name} css={mediaImageCss} />
				</div>
			)
		}
		case 'video': {
			if (!data.mediaHref) {
				throw new Error(`Video preview is missing a raw href for ${heading}.`)
			}
			return (
				<div css={mediaPreviewCss} data-testid="package-files-video">
					{/* oxlint-disable-next-line jsx-a11y/media-has-caption -- repo videos have no sidecar captions; filename is the accessible name */}
					<video
						src={data.mediaHref}
						controls
						preload="metadata"
						aria-label={packageFileBaseName(heading)}
						css={mediaVideoCss}
					>
						Your browser cannot play this video.
					</video>
				</div>
			)
		}
		case 'audio': {
			if (!data.mediaHref) {
				throw new Error(`Audio preview is missing a raw href for ${heading}.`)
			}
			return (
				<div css={mediaPreviewCss} data-testid="package-files-audio">
					{/* oxlint-disable-next-line jsx-a11y/media-has-caption -- repo audio has no sidecar captions; filename is the accessible name */}
					<audio
						src={data.mediaHref}
						controls
						preload="metadata"
						aria-label={packageFileBaseName(heading)}
						css={mediaAudioCss}
					>
						Your browser cannot play this audio.
					</audio>
				</div>
			)
		}
		case 'binary':
			return (
				<p css={binaryCss} data-testid="package-files-binary">
					This is a binary file and cannot be previewed.
				</p>
			)
		case 'code':
		case 'text':
		case null:
			return (
				<div
					css={[codeCss, wrapLines && wrappedCodeCss]}
					data-testid="package-files-code"
				>
					{renderHighlightedCode(
						data.contentHighlighted ??
							plainHighlightedCode(body, data.language ?? 'plaintext'),
					)}
				</div>
			)
		default: {
			const exhaustive: never = contentKind
			throw new Error(`Unknown package file content kind: ${exhaustive}`)
		}
	}
}

function searchIcon() {
	return renderIcon('search', { size: '14' })
}

// Same box as the site header (`navCss`): `layoutMaxWidths.extended` centered,
// inset by `pageGutter`. A container that picks its own padding renders wider
// than the nav above it.
// This route owns its gutters — the shell leaves it unpadded (`app.tsx`), so
// the same box as the site header lines the two up at every width.
const articleCss = packageDetailPageCss

const headCss = {
	// Lifted out of the `page` view transition (see `public/styles.css`) so the
	// title does not slide on every in-explorer file switch.
	// The back link reads as part of this head, so it sits tight to the title.
	marginTop: spacing.sm,
	display: 'grid',
	gap: spacing.xs,
} satisfies CSSObject

const titleCss = {
	margin: 0,
	fontSize: typography.fontSize['2xl'],
	fontWeight: typography.fontWeight.semibold,
	overflowWrap: 'anywhere' as const,
} satisfies CSSObject

const layoutCss = {
	position: 'relative',
	display: 'flex',
	flexDirection: 'column',
	gap: spacing.md,
} satisfies CSSObject

const treeCss = {
	border: `1px solid ${colors.border}`,
	borderRadius: radius.md,
	backgroundColor: colors.surface,
	minWidth: 0,
	overflow: 'hidden',
} satisfies CSSObject

const treeHeadCss = {
	display: 'flex',
	alignItems: 'center',
	justifyContent: 'space-between',
	gap: spacing.sm,
	padding: spacing.sm,
	paddingInlineStart: spacing.md,
} satisfies CSSObject

const treeHeadingCss = {
	margin: 0,
	fontSize: typography.fontSize.lg,
	fontWeight: typography.fontWeight.semibold,
	color: colors.text,
} satisfies CSSObject

// The icon is positioned against the input, not the padded wrapper around it —
// anchoring it to the wrapper puts it outside the field by the padding.
const filterFieldCss = {
	width: 'min(100%, 22rem)',
	minWidth: 0,
	position: 'relative' as const,
	display: 'flex',
	alignItems: 'center',
} satisfies CSSObject

const filterIconCss = {
	position: 'absolute' as const,
	left: '0.625rem',
	top: '50%',
	translate: '0 -50%',
	display: 'inline-flex',
	color: colors.textMuted,
	pointerEvents: 'none' as const,
} satisfies CSSObject

const filterInputCss = {
	width: '100%',
	minWidth: 0,
	height: '2.25rem',
	padding: `0 ${spacing.sm} 0 ${spacing.xl}`,
} satisfies CSSObject

const treeScrollCss = {
	maxHeight: '38rem',
	overflowY: 'auto' as const,
	padding: `0 ${spacing.sm} ${spacing.sm}`,
	// Stacked above the file, the tree must not push the content off-screen.
	[mq.tablet]: {
		maxHeight: '18rem',
	},
} satisfies CSSObject

const treeListCss = {
	margin: 0,
	padding: 0,
	listStyle: 'none',
	'& ul': {
		margin: 0,
		padding: 0,
		listStyle: 'none',
	},
} satisfies CSSObject

const rowCss = {
	display: 'flex',
	alignItems: 'center',
	gap: spacing.sm,
	flex: 1,
	minWidth: 0,
	height: '2rem',
	padding: `0 ${spacing.sm}`,
	borderRadius: radius.sm,
	color: colors.text,
	fontSize: typography.fontSize.sm,
	fontWeight: typography.fontWeight.medium,
	textDecoration: 'none',
	'&:hover': {
		backgroundColor: colors.primarySoftest,
		color: colors.primaryText,
	},
} satisfies CSSObject

const rowCurrentCss = {
	...rowCss,
	backgroundColor: colors.primarySoft,
	color: colors.primaryText,
	fontWeight: typography.fontWeight.semibold,
} satisfies CSSObject

const rowIconCss = {
	display: 'inline-flex',
	flex: 'none',
	color: colors.textMuted,
} satisfies CSSObject

const rowNameCss = {
	flex: 1,
	minWidth: 0,
	overflow: 'hidden',
	textOverflow: 'ellipsis',
	whiteSpace: 'nowrap' as const,
} satisfies CSSObject

const rowMetaCss = {
	flex: 'none',
	fontSize: typography.fontSize.xs,
	fontWeight: typography.fontWeight.normal,
	color: colors.textMuted,
} satisfies CSSObject

const contentCss = {
	// Named so the file pane cross-fades in place instead of sliding up with
	// the page; its group is pinned so the box does not morph between the
	// old and new file's heights.
	minWidth: 0,
	border: `1px solid ${colors.border}`,
	borderRadius: radius.md,
	backgroundColor: colors.surface,
	overflow: 'hidden',
} satisfies CSSObject

const contentToolbarCss = {
	display: 'flex',
	alignItems: 'center',
	justifyContent: 'space-between',
	flexWrap: 'wrap' as const,
	gap: spacing.sm,
	padding: `${spacing.sm} ${spacing.md}`,
	borderBottom: `1px solid ${colors.border}`,
} satisfies CSSObject

/** The smallest comfortable tap target. */
const touchTargetSize = '2.75rem'

const contentActionsCss = {
	display: 'inline-flex',
	alignItems: 'center',
	flexShrink: 0,
	height: '2rem',
	boxSizing: 'border-box',
	border: `1px solid ${colors.border}`,
	borderRadius: radius.sm,
	'& button, & a': {
		minHeight: 0,
		height: '1.875rem',
		boxSizing: 'border-box',
		border: 0,
		borderRadius: radius.sm,
		boxShadow: 'none',
		'&:not(:disabled):hover, &:not(:disabled):active': {
			boxShadow: 'none',
			transform: 'none',
		},
		'&:focus-visible': {
			outline: `2px solid ${colors.primary}`,
			outlineOffset: '-2px',
		},
	},
	'& > span > button, & > span > a': {
		width: '1.875rem',
		padding: 0,
	},
	'@media (pointer: coarse)': {
		height: touchTargetSize,
		'& button, & a': { height: touchTargetSize },
		'& > span > button, & > span > a': { width: touchTargetSize },
	},
} satisfies CSSObject

const rawLinkCss = {
	textDecoration: 'none',
}

const openButtonCss = {
	height: '2rem',
	minHeight: 0,
	'@media (pointer: coarse)': { height: touchTargetSize },
	boxSizing: 'border-box',
	padding: `0 ${spacing.sm}`,
	...getControlCornerCss('xs'),
	border: 0,
	boxShadow: 'none',
	'&:not(:disabled):hover, &:not(:disabled):active': {
		boxShadow: 'none',
		transform: 'none',
	},
} satisfies CSSObject

const contentHeadingWrapCss = {
	display: 'flex',
	alignItems: 'center',
	gap: spacing.sm,
	minWidth: 0,
	color: colors.textMuted,
	// The toolbar wraps on a phone; the name stays beside Open instead of
	// drifting to the far edge of the first row.
	[mq.mobile]: { flex: '1 1 auto' },
} satisfies CSSObject

const headingIconCss = {
	display: 'inline-flex',
	flex: 'none',
} satisfies CSSObject

// `overflow-wrap: anywhere` broke the path one character per line as soon as
// the toolbar squeezed it; the path truncates instead, with the full location
// in the title tooltip and the tree alongside.
const contentHeadingCss = {
	margin: 0,
	minWidth: 0,
	fontFamily: typography.fontFamilyMono,
	fontSize: typography.fontSize.sm,
	fontWeight: typography.fontWeight.semibold,
	color: colors.text,
	overflow: 'hidden',
	textOverflow: 'ellipsis',
	whiteSpace: 'nowrap' as const,
} satisfies CSSObject

const contentMetaCss = {
	flex: 'none',
	fontSize: typography.fontSize.xs,
	lineHeight: 1.25,
	color: colors.textMuted,
	[mq.mobile]: {
		display: 'none',
	},
} satisfies CSSObject

// Rendered markdown is prose, so it gets the reading inset the code view gets
// from its own gutter and `pre` padding.
const markdownCss = {
	...proseCss,
	padding: spacing.lg,
	// The panel supplies the inset, so the prose block adds none of its own and
	// the first block — a heading here, which `proseCss` only zeroes for a
	// leading paragraph — starts flush with the padding.
	marginTop: 0,
	'& > :first-child': {
		marginTop: 0,
	},
	// Guide/blog `proseCss` tables keep real column layout. README files
	// sit in a narrower explorer column, so this view still sizes to
	// `max-content` and scrolls instead of wrapping every cell.
	'& table': {
		display: 'block',
		width: 'max-content',
		maxWidth: '100%',
		overflowX: 'auto',
		margin: `${spacing.md} 0 0`,
		borderCollapse: 'collapse',
		fontSize: typography.fontSize.sm,
	},
	'& th, & td': {
		padding: `${spacing.sm} ${spacing.md}`,
		border: `1px solid ${colors.border}`,
		textAlign: 'left' as const,
		verticalAlign: 'top' as const,
	},
	'& th': {
		fontWeight: typography.fontWeight.semibold,
		backgroundColor: colors.background,
		whiteSpace: 'nowrap' as const,
	},
	'& td code': {
		whiteSpace: 'nowrap' as const,
	},
	'& img': {
		display: 'block',
		maxWidth: '100%',
		height: 'auto',
		margin: `${spacing.md} 0 0`,
		borderRadius: radius.md,
		border: `1px solid ${colors.border}`,
	},
} satisfies CSSObject

// Line numbers ride Shiki's own `.line` spans as a CSS counter, so the
// highlighter keeps emitting one flat token tree.
const packageFileLineNumberWidth = '2.5rem'

const codeCss = {
	width: '100%',
	minWidth: 0,
	overflow: 'hidden',
	'& pre': {
		maxWidth: '100%',
		boxSizing: 'border-box',
		margin: 0,
		padding: `${spacing.md} 0`,
		overflowX: 'auto' as const,
		fontFamily: typography.fontFamilyMono,
		fontSize: '0.8125rem',
		lineHeight: 1.55,
	},
	// Padding lives on `code`, not the .line spans, so the fallback output
	// (plaintext before the Shiki chunk resolves, or an oversized file) gets
	// the same gutters as highlighted lines.
	//
	// `fit-content` + min-width: 100% sizes `code` to the longest line (and
	// at least the pane). Block `.line` children stretch to that box so
	// hover paint covers the full scroll width, not just the tokens.
	'& code': {
		display: 'block',
		width: 'fit-content',
		minWidth: '100%',
		boxSizing: 'border-box',
		paddingInline: spacing.md,
		counterReset: 'package-file-line',
	},
	'& .line': {
		display: 'block',
		position: 'relative' as const,
		// Tab stops start at the content edge. An in-flow number + gap ate
		// into the first tab stop, so a leading tab was shorter than later
		// tabs on the same line. Keep the gutter as padding and paint the
		// number on top so every tab is a full `tab-size`.
		paddingInlineStart: `calc(${packageFileLineNumberWidth} + ${spacing.md})`,
		minHeight: '1.55em',
		counterIncrement: 'package-file-line',
	},
	'& .line:hover': {
		backgroundColor: colors.primarySoftest,
	},
	'& .line::before': {
		content: 'counter(package-file-line)',
		position: 'absolute' as const,
		insetInlineStart: 0,
		width: packageFileLineNumberWidth,
		textAlign: 'right' as const,
		color: colors.textMuted,
		opacity: 0.65,
		userSelect: 'none' as const,
	},
} satisfies CSSObject

const wrappedCodeCss = {
	'& code': {
		width: '100%',
		whiteSpace: 'pre-wrap',
		overflowWrap: 'anywhere',
	},
} satisfies CSSObject

const mediaPreviewCss = {
	display: 'flex',
	justifyContent: 'center',
	alignItems: 'center',
	padding: spacing.lg,
	minHeight: '12rem',
	backgroundColor: colors.background,
} satisfies CSSObject

const mediaImageCss = {
	display: 'block',
	maxWidth: '100%',
	maxHeight: '36rem',
	height: 'auto',
	borderRadius: radius.sm,
} satisfies CSSObject

const mediaVideoCss = {
	display: 'block',
	width: '100%',
	maxWidth: '40rem',
	maxHeight: '36rem',
	backgroundColor: colors.surface,
} satisfies CSSObject

const mediaAudioCss = {
	width: '100%',
	maxWidth: '28rem',
} satisfies CSSObject

const binaryCss = {
	margin: 0,
	padding: spacing.lg,
	color: colors.textMuted,
	fontSize: typography.fontSize.sm,
} satisfies CSSObject

const emptyCss = {
	margin: `0 ${spacing.md} ${spacing.md}`,
	color: colors.textMuted,
	fontSize: typography.fontSize.sm,
} satisfies CSSObject

const dirListCss = {
	margin: 0,
	padding: 0,
	listStyle: 'none',
} satisfies CSSObject

const dirLinkCss = {
	display: 'flex',
	alignItems: 'center',
	gap: spacing.sm,
	padding: `0 ${spacing.md}`,
	height: '2.75rem',
	borderBottom: `1px solid ${colors.border}`,
	color: colors.text,
	fontSize: typography.fontSize.sm,
	fontWeight: typography.fontWeight.medium,
	textDecoration: 'none',
	'&:hover': {
		backgroundColor: colors.primarySoftest,
		color: colors.primaryText,
	},
} satisfies CSSObject
