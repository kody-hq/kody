import { compactCorners } from './control-corners.ts'
import { proseCss } from './prose.ts'
import { css, type TokenamiProperties } from '@tokenami/css'
import { appHotkeys } from '../commands/hotkeys.ts'
import { ShortcutContext } from '../commands/shortcut-context.tsx'
import { Button } from './button.tsx'
import { Menu, MenuCheckboxItem, MenuContent, MenuTrigger } from './menu.tsx'
import { useHotkeys } from '@tanstack/react-hotkeys'
import { useRouter } from '@tanstack/react-router'
import { WorkspaceBreadcrumbs } from '../pages/workspace-breadcrumbs.tsx'
import { WorkspaceFileBrowser } from '../pages/workspace-file-browser.tsx'
import { detectFileMediaType } from '#universal/file-viewers.ts'
import { FileGlyph } from './file-glyph.tsx'
import { workspaceDirectoryMediaType } from '#universal/workspace-page.ts'
import { SkillReadAcknowledgement } from './skill-read-acknowledgement.tsx'

import {
	type ReactNode,
	useId,
	useCallback,
	useMemo,
	useRef,
	useState,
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
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { packageDetailPageCss } from '#universal/styles/style-primitives.ts'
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
	const fullView = canOpen && fullPath === data.selectedPath
	const wasFullView = useRef(false)

	// The explorer stays mounted while the preview comes and goes, so it owns
	// focus handoff between the file view and the columns.
	const explorerRef = useCallback(
		(node: HTMLDivElement | null) => {
			explorer.current = node
			if (!node || wasFullView.current === fullView) return
			wasFullView.current = fullView
			if (fullView) {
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
		[data.selectedPath, fullView],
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
			{...css(fullView || hideExplorer ? contentCss : { '--min-width': '0' })}
			aria-label="Selected file"
			ref={fileView}
			tabIndex={fullView ? -1 : undefined}
			data-file-column-browser={fullView ? true : undefined}
		>
			<div
				key={data.contentPath ?? data.selectedPath}
				ref={resetPreviewScroll}
				{...css({ '--display': 'contents' })}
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
								{...css(rawLinkCss, openButtonCss)}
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
			{...css(
				embedded
					? {
							'--min-width': '0',
							'--min-height': '0',
							'--display': 'flex',
							'--flex-direction': 'column',
							'--flex': 1,
						}
					: articleCss,
			)}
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
					<SiteLink
						href={withInstallOrg(data.backHref, installOrg)}
						className={backLinkClass}
					>
						{arrowLeftIcon()} {data.backLabel}
					</SiteLink>
					<header className={headClass}>
						<h1 className={titleClass}>{data.title}</h1>
					</header>
				</>
			)}
			<Panel>
				{installStrip}
				<div
					ref={explorerRef}
					{...css(
						layoutCss,
						embedded && { '--margin-top': 0 },
						fillHeight && { '--flex': 1, '--min-height': '0' },
					)}
				>
					<ShortcutContext id="files" />
					{!hideExplorer && (
						<div
							ref={columns}
							role="region"
							aria-label="Files"
							inert={fullView}
							{...css(
								treeCss,
								fullView && {
									'--position': 'absolute',
									'--inset-inline': '0',
									'--visibility': 'hidden',
								},
							)}
						>
							<div className={treeHeadClass}>
								<h2 className={treeHeadingClass}>Files</h2>
								<div className={filterFieldClass}>
									<span className={filterIconClass}>{searchIcon()}</span>
									<Input
										type="text"
										role="searchbox"
										inputMode="search"
										autoComplete="off"
										placeholder="Go to file"
										aria-label="Filter files"
										{...css(filterInputCss)}
										value={query}
										onChange={(event) => setQuery(event.currentTarget.value)}
									/>
								</div>
							</div>
							{query.trim() ? (
								<div className={treeScrollClass}>
									{renderMatches(data, query, hrefForFile)}
								</div>
							) : entries.length ? (
								<div
									{...css({
										'--display': 'flex',
										'--height': 'max(24rem, 58dvh)',
									})}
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
																{...css(
																	file.id === data.selectedPath
																		? { '--display': 'contents' }
																		: stalePreviewCss,
																)}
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
								<p className={emptyClass}>No published files.</p>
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

/** A new file starts at its first line, even when the preview column was reused. */
function resetPreviewScroll(node: HTMLElement | null) {
	node?.closest('[data-workspace-item]')?.scrollTo({ top: 0, left: 0 })
}

const stalePreviewCss: TokenamiProperties = {
	'--display': 'flex',
	'--flex-direction': 'column',
	'--flex': 1,
	'--min-width': '0',
	'--min-height': '0',
	'--animation': 'stale-preview-dim 0.2s ease 300ms forwards',
	'--reduce-motion_animation-duration': '0s',
}

const maxFilterMatches = 100

function renderMatches(
	data: PackageFilesLoaderData,
	query: string,
	fileHref: (path: string) => string,
): ReactNode {
	const matches = data.paths.filter((path) => matchesSearchQuery(query, [path]))
	if (matches.length === 0) {
		return <p className={emptyClass}>No file matches that filter.</p>
	}
	const overflow = matches.length - maxFilterMatches
	return (
		<ul className={treeListClass}>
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
							{...css(data.selectedPath === path ? rowCurrentCss : rowCss)}
						>
							<span className={rowIconClass}>
								<FileGlyph
									mediaType={detectFileMediaType(path, '')}
									name={name}
								/>
							</span>
							<span className={rowNameClass}>{name}</span>
							{directory ? (
								<span className={rowMetaClass}>{directory}</span>
							) : null}
						</SiteLink>
					</li>
				)
			})}
			{overflow > 0 ? (
				<li>
					<p className={emptyClass}>
						…and {overflow} more. Keep typing to narrow.
					</p>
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
					{...css(contentToolbarCss, {
						'--padding': `${spacing.sm} ${spacing.sm}`,
						'--flex-shrink': 0,
					})}
				>
					<div {...css(contentHeadingWrapCss)}>
						<span className={headingIconClass}>
							<FileGlyph mediaType={workspaceDirectoryMediaType} />
						</span>
						<h2 className={contentHeadingClass}>
							{data.selectedPath ? data.selectedPath : 'Package root'}
						</h2>
					</div>
				</div>
				{data.children.length === 0 ? (
					<p className={emptyClass}>This folder is empty.</p>
				) : (
					<ul className={dirListClass}>
						{data.children.map((child) => (
							<li key={child.path}>
								<SiteLink href={fileHref(child.path)} className={dirLinkClass}>
									<span className={rowIconClass}>
										<FileGlyph
											mediaType={
												child.kind === 'directory'
													? workspaceDirectoryMediaType
													: detectFileMediaType(child.path, '')
											}
											name={child.name}
										/>
									</span>
									<span className={rowNameClass}>{child.name}</span>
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
			{...css({
				'--display': 'flex',
				'--flex-direction': 'column',
				'--min-height': '0',
				'--flex': 1,
			})}
		>
			<div
				{...css(contentToolbarCss, {
					'--padding': `${spacing.sm} ${spacing.sm}`,
					'--flex-shrink': 0,
				})}
			>
				{viewAction}
				<div
					{...css(
						contentHeadingWrapCss,
						Boolean(fullBreadcrumbs) && {
							'--flex': '1 1 22rem',
							'--align-items': 'baseline',
						},
					)}
				>
					{fullBreadcrumbs ? (
						fullBreadcrumbs
					) : (
						<>
							<span className={headingIconClass}>
								<FileGlyph
									mediaType={detectFileMediaType(heading, '')}
									name={heading}
								/>
							</span>
							<h2 className={contentHeadingClass} title={heading}>
								{packageFileBaseName(heading)}
							</h2>
						</>
					)}
					{byteLength > 0 || kindLabel ? (
						<span className={contentMetaClass}>
							{showTextMeta ? `${countLines(body)} lines · ` : ''}
							{byteLength > 0 ? formatBytes(byteLength) : ''}
							{kindLabel ? `${byteLength > 0 ? ' · ' : ''}${kindLabel}` : ''}
						</span>
					) : null}
				</div>
				<div {...css({ '--display': 'flex', '--gap': spacing.xs })}>
					{data.contentKind === 'markdown' ? (
						<div
							{...css({
								'--width': raw ? '4.75rem' : '6.75rem',
								'--flex-shrink': 0,
								'--{&_button[data-field-ring]}_border-color': 'transparent',
								'--{&_button[data-field-ring]}_background-color': 'transparent',
								'--{&_button[data-field-ring]}_box-shadow': 'none',
							})}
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
							{...css(contentActionsCss, { '--border': '0' })}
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
									{...css(rawLinkCss)}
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
								type="button"
								aria-label="Preview options"
								title="Preview options"
								{...css(openButtonCss, {
									'--width': '2rem',
									'--padding': 0,
									'--border': '0',
								})}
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
			<div
				{...css({
					'--overflow': 'auto',
					'--min-width': '0',
					'--min-height': '0',
					'--flex': 1,
				})}
			>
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
				<div {...css(markdownCss)} data-testid="package-files-markdown">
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
				<div className={mediaPreviewClass} data-testid="package-files-image">
					{/* SVG is XSS-sensitive: preview only via <img src> to the
					    allowlisted /raw/ route. Never inject SVG markup. */}
					<img src={data.mediaHref} alt={name} className={mediaImageClass} />
				</div>
			)
		}
		case 'video': {
			if (!data.mediaHref) {
				throw new Error(`Video preview is missing a raw href for ${heading}.`)
			}
			return (
				<div className={mediaPreviewClass} data-testid="package-files-video">
					{/* oxlint-disable-next-line jsx-a11y/media-has-caption -- repo videos have no sidecar captions; filename is the accessible name */}
					<video
						src={data.mediaHref}
						controls
						preload="metadata"
						aria-label={packageFileBaseName(heading)}
						className={mediaVideoClass}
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
				<div className={mediaPreviewClass} data-testid="package-files-audio">
					{/* oxlint-disable-next-line jsx-a11y/media-has-caption -- repo audio has no sidecar captions; filename is the accessible name */}
					<audio
						src={data.mediaHref}
						controls
						preload="metadata"
						aria-label={packageFileBaseName(heading)}
						{...css(mediaAudioCss)}
					>
						Your browser cannot play this audio.
					</audio>
				</div>
			)
		}
		case 'binary':
			return (
				<p className={binaryClass} data-testid="package-files-binary">
					This is a binary file and cannot be previewed.
				</p>
			)
		case 'code':
		case 'text':
		case null:
			return (
				<div
					{...css(codeCss, wrapLines && wrappedCodeCss)}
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

function arrowLeftIcon() {
	return renderIcon('arrow-left', { size: '14' })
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

const [backLinkClass] = css.compose({
	// Pinned out of the `page` transition with the rest of the explorer chrome.
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--gap': 'var(--space_xs)',
	'--font-size': 'var(--size_sm)',
	'--font-weight': 'var(--weight_medium)',
	'--color': 'var(--color_primary-text)',
	'--text-decoration': 'none',
	'--hover_color': 'var(--color_text)',
})()

const [headClass] = css.compose({
	// Lifted out of the `page` view transition (see `public/styles.css`) so the
	// title does not slide on every in-explorer file switch.
	// The back link reads as part of this head, so it sits tight to the title.
	'--margin-top': 'var(--space_sm)',
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
})()

const [titleClass] = css.compose({
	'--margin': 0,
	'--font-size': 'var(--size_2xl)',
	'--font-weight': 'var(--weight_semibold)',
	'--overflow-wrap': 'anywhere',
})()

const layoutCss = {
	'--position': 'relative',
	'--display': 'flex',
	'--flex-direction': 'column',
	'--gap': spacing.md,
} satisfies TokenamiProperties

const treeCss = {
	'--border': `1px solid ${colors.border}`,
	'--border-radius': radius.md,
	'--background-color': colors.surface,
	'--min-width': '0',
	'--overflow': 'hidden',
} satisfies TokenamiProperties

const [treeHeadClass] = css.compose({
	'--display': 'flex',
	'--align-items': 'center',
	'--justify-content': 'space-between',
	'--gap': 'var(--space_sm)',
	'--padding': 'var(--space_sm)',
	'--padding-inline-start': 'var(--space_md)',
})()

const [treeHeadingClass] = css.compose({
	'--margin': 0,
	'--font-size': 'var(--size_lg)',
	'--font-weight': 'var(--weight_semibold)',
	'--color': 'var(--color_text)',
})()

// The icon is positioned against the input, not the padded wrapper around it —
// anchoring it to the wrapper puts it outside the field by the padding.
const [filterFieldClass] = css.compose({
	'--width': 'min(100%, 22rem)',
	'--min-width': '0',
	'--position': 'relative',
	'--display': 'flex',
	'--align-items': 'center',
})()

const [filterIconClass] = css.compose({
	'--position': 'absolute',
	'--left': '0.625rem',
	'--top': '50%',
	'--translate': '0 -50%',
	'--display': 'inline-flex',
	'--color': 'var(--color_text-muted)',
	'--pointer-events': 'none',
})()

const filterInputCss = {
	'--width': '100%',
	'--min-width': '0',
	'--height': '2.25rem',
	'--padding': `0 ${spacing.sm} 0 ${spacing.xl}`,
} satisfies TokenamiProperties

const [treeScrollClass] = css.compose({
	'--max-height': '38rem',
	'--overflow-y': 'auto',
	'--padding': '0 var(--space_sm) var(--space_sm)',
	// Stacked above the file, the tree must not push the content off-screen.
	'--tablet_max-height': '18rem',
})()

const [treeListClass] = css.compose({
	'--margin': 0,
	'--padding': 0,
	'--list-style': 'none',
	'--{&_ul}_margin': 0,
	'--{&_ul}_padding': 0,
	'--{&_ul}_list-style': 'none',
})()

const rowCss = {
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': spacing.sm,
	'--flex': 1,
	'--min-width': '0',
	'--height': '2rem',
	'--padding': `0 ${spacing.sm}`,
	'--border-radius': radius.sm,
	'--color': colors.text,
	'--font-size': typography.fontSize.sm,
	'--font-weight': typography.fontWeight.medium,
	'--text-decoration': 'none',
	'--hover_background-color': colors.primarySoftest,
	'--hover_color': colors.primaryText,
} satisfies TokenamiProperties

const rowCurrentCss = css(rowCss, {
	'--background-color': colors.primarySoft,
	'--color': colors.primaryText,
	'--font-weight': typography.fontWeight.semibold,
}).style

const [rowIconClass] = css.compose({
	'--display': 'inline-flex',
	'--flex': 'none',
	'--color': 'var(--color_text-muted)',
})()

const [rowNameClass] = css.compose({
	'--flex': 1,
	'--min-width': '0',
	'--overflow': 'hidden',
	'--text-overflow': 'ellipsis',
	'--white-space': 'nowrap',
})()

const [rowMetaClass] = css.compose({
	'--flex': 'none',
	'--font-size': 'var(--size_xs)',
	'--font-weight': 'var(--weight_normal)',
	'--color': 'var(--color_text-muted)',
})()

const contentCss = {
	// Named so the file pane cross-fades in place instead of sliding up with
	// the page; its group is pinned so the box does not morph between the
	// old and new file's heights.
	'--min-width': '0',
	'--border': `1px solid ${colors.border}`,
	'--border-radius': radius.md,
	'--background-color': colors.surface,
	'--overflow': 'hidden',
} satisfies TokenamiProperties

const contentToolbarCss = {
	'--display': 'flex',
	'--align-items': 'center',
	'--justify-content': 'space-between',
	'--flex-wrap': 'wrap',
	'--gap': spacing.sm,
	'--padding': `${spacing.sm} ${spacing.md}`,
	'--border-bottom': `1px solid ${colors.border}`,
} satisfies TokenamiProperties

const contentActionsCss = {
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--flex-shrink': 0,
	'--height': '2rem',
	'--box-sizing': 'border-box',
	'--border': `1px solid ${colors.border}`,
	'--border-radius': radius.sm,
	'--{&_button,&_a}_min-height': '0',
	'--{&_button,&_a}_height': '1.875rem',
	'--{&_button,&_a}_box-sizing': 'border-box',
	'--{&_button,&_a}_border': '0',
	'--{&_button,&_a}_border-radius': radius.sm,
	'--{&_button,&_a}_box-shadow': 'none',
	'--{&_button:not(:disabled):hover,&_a:not(:disabled):hover,&_button:not(:disabled):active,&_a:not(:disabled):active}_box-shadow':
		'none',
	'--{&_button:not(:disabled):hover,&_a:not(:disabled):hover,&_button:not(:disabled):active,&_a:not(:disabled):active}_transform':
		'none',
	'--{&_button:focus-visible,&_a:focus-visible}_outline': `2px solid ${colors.primary}`,
	'--{&_button:focus-visible,&_a:focus-visible}_outline-offset': '-2px',
	'--{&>span>button,&>span>a}_width': '1.875rem',
	'--{&>span>button,&>span>a}_padding': 0,
} satisfies TokenamiProperties

const rawLinkCss = { '--text-decoration': 'none' }

const [, openButtonCss] = css.compose({
	includes: [compactCorners],
	'--height': '2rem',
	'--min-height': '0',
	'--box-sizing': 'border-box',
	'--padding': '0 var(--space_sm)',
	'--border': '0',
	'--box-shadow': 'none',
	'--{&:not(:disabled):hover,&:not(:disabled):active}_box-shadow': 'none',
	'--{&:not(:disabled):hover,&:not(:disabled):active}_transform': 'none',
})()

const contentHeadingWrapCss = {
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': spacing.sm,
	'--min-width': '0',
	'--color': colors.textMuted,
} satisfies TokenamiProperties

const [headingIconClass] = css.compose({
	'--display': 'inline-flex',
	'--flex': 'none',
})()

// `overflow-wrap: anywhere` broke the path one character per line as soon as
// the toolbar squeezed it; the path truncates instead, with the full location
// in the title tooltip and the tree alongside.
const [contentHeadingClass] = css.compose({
	'--margin': 0,
	'--min-width': '0',
	'--font-family': 'var(--font_mono)',
	'--font-size': 'var(--size_sm)',
	'--font-weight': 'var(--weight_semibold)',
	'--color': 'var(--color_text)',
	'--overflow': 'hidden',
	'--text-overflow': 'ellipsis',
	'--white-space': 'nowrap',
})()

const [contentMetaClass] = css.compose({
	'--flex': 'none',
	'--font-size': 'var(--size_xs)',
	'--line-height': 1.25,
	'--color': 'var(--color_text-muted)',
	'--mobile_display': 'none',
})()

// Rendered markdown is prose, so it gets the reading inset the code view gets
// from its own gutter and `pre` padding.
const markdownCss = css(proseCss, {
	'--padding': spacing.lg,

	// The panel supplies the inset, so the prose block adds none of its own and
	// the first block — a heading here, which `proseCss` only zeroes for a
	// leading paragraph — starts flush with the padding.
	'--margin-top': 0,
	'--{&>:first-child}_margin-top': 0,

	// Guide/blog `proseCss` tables keep real column layout. README files
	// sit in a narrower explorer column, so this view still sizes to
	// `max-content` and scrolls instead of wrapping every cell.
	'--{&_table}_display': 'block',
	'--{&_table}_width': 'max-content',
	'--{&_table}_max-width': '100%',
	'--{&_table}_overflow-x': 'auto',
	'--{&_table}_margin': `${spacing.md} 0 0`,
	'--{&_table}_border-collapse': 'collapse',
	'--{&_table}_font-size': typography.fontSize.sm,
	'--{&_th,&_td}_padding': `${spacing.sm} ${spacing.md}`,
	'--{&_th,&_td}_border': `1px solid ${colors.border}`,
	'--{&_th,&_td}_text-align': 'left',
	'--{&_th,&_td}_vertical-align': 'top',
	'--{&_th}_font-weight': typography.fontWeight.semibold,
	'--{&_th}_background-color': colors.background,
	'--{&_th}_white-space': 'nowrap',
	'--{&_td_code}_white-space': 'nowrap',
	'--{&_img}_display': 'block',
	'--{&_img}_max-width': '100%',
	'--{&_img}_height': 'auto',
	'--{&_img}_margin': `${spacing.md} 0 0`,
	'--{&_img}_border-radius': radius.md,
	'--{&_img}_border': `1px solid ${colors.border}`,
}).style

// Line numbers ride Shiki's own `.line` spans as a CSS counter, so the
// highlighter keeps emitting one flat token tree.
const packageFileLineNumberWidth = '2.5rem'

const codeCss = {
	'--width': '100%',
	'--min-width': '0',
	'--overflow': 'hidden',
	'--{&_pre}_max-width': '100%',
	'--{&_pre}_box-sizing': 'border-box',
	'--{&_pre}_margin': 0,
	'--{&_pre}_padding': `${spacing.md} 0`,
	'--{&_pre}_overflow-x': 'auto',
	'--{&_pre}_font-family': typography.fontFamilyMono,
	'--{&_pre}_font-size': '0.8125rem',
	'--{&_pre}_line-height': 1.55,

	// Padding lives on `code`, not the .line spans, so the fallback output
	// (plaintext before the Shiki chunk resolves, or an oversized file) gets
	// the same gutters as highlighted lines.
	//
	// `fit-content` + min-width: 100% sizes `code` to the longest line (and
	// at least the pane). Block `.line` children stretch to that box so
	// hover paint covers the full scroll width, not just the tokens.
	'--{&_code}_display': 'block',
	'--{&_code}_width': 'fit-content',
	'--{&_code}_min-width': '100%',
	'--{&_code}_box-sizing': 'border-box',
	'--{&_code}_padding-inline': spacing.md,
	'--{&_code}_counter-reset': 'package-file-line',
	'--{&_.line}_display': 'block',
	'--{&_.line}_position': 'relative',

	// Tab stops start at the content edge. An in-flow number + gap ate
	// into the first tab stop, so a leading tab was shorter than later
	// tabs on the same line. Keep the gutter as padding and paint the
	// number on top so every tab is a full `tab-size`.
	'--{&_.line}_padding-inline-start': `calc(${packageFileLineNumberWidth} + ${spacing.md})`,
	'--{&_.line}_min-height': '1.55em',
	'--{&_.line}_counter-increment': 'package-file-line',
	'--{&_.line:hover}_background-color': colors.primarySoftest,
	'--{&_.line::before}_content': 'counter(package-file-line)',
	'--{&_.line::before}_position': 'absolute',
	'--{&_.line::before}_inset-inline-start': '0',
	'--{&_.line::before}_width': packageFileLineNumberWidth,
	'--{&_.line::before}_text-align': 'right',
	'--{&_.line::before}_color': colors.textMuted,
	'--{&_.line::before}_opacity': 0.65,
	'--{&_.line::before}_user-select': 'none',
} satisfies TokenamiProperties

const wrappedCodeCss = {
	'--{&_code}_width': '100%',
	'--{&_code}_white-space': 'pre-wrap',
	'--{&_code}_overflow-wrap': 'anywhere',
} satisfies TokenamiProperties

const [mediaPreviewClass] = css.compose({
	'--display': 'flex',
	'--justify-content': 'center',
	'--align-items': 'center',
	'--padding': 'var(--space_lg)',
	'--min-height': '12rem',
	'--background-color': 'var(--color_background)',
})()

const [mediaImageClass] = css.compose({
	'--display': 'block',
	'--max-width': '100%',
	'--max-height': '36rem',
	'--height': 'auto',
	'--border-radius': 'var(--radius_sm)',
})()

const [mediaVideoClass] = css.compose({
	'--display': 'block',
	'--width': '100%',
	'--max-width': '40rem',
	'--max-height': '36rem',
	'--background-color': 'var(--color_surface)',
})()

const mediaAudioCss = {
	'--width': '100%',
	'--max-width': '28rem',
} satisfies TokenamiProperties

const [binaryClass] = css.compose({
	'--margin': 0,
	'--padding': 'var(--space_lg)',
	'--color': 'var(--color_text-muted)',
	'--font-size': 'var(--size_sm)',
})()

const [emptyClass] = css.compose({
	'--margin': 'var(--space_sm) var(--space_sm)',
	'--color': 'var(--color_text-muted)',
	'--font-size': 'var(--size_sm)',
})()

const [dirListClass] = css.compose({
	'--margin': 0,
	'--padding': 0,
	'--list-style': 'none',
})()

const [dirLinkClass] = css.compose({
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
	'--padding': '0 var(--space_md)',
	'--height': '2.75rem',
	'--border-bottom': '1px solid var(--color_border)',
	'--color': 'var(--color_text)',
	'--font-size': 'var(--size_sm)',
	'--font-weight': 'var(--weight_medium)',
	'--text-decoration': 'none',
	'--hover_background-color': 'var(--color_primary-softest)',
	'--hover_color': 'var(--color_primary-text)',
})()
