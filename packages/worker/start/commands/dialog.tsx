/** @jsxImportSource @emotion/react */
import { Inline, stackCss } from '../components/layout.tsx'
import { orgSlugFromPathname } from '#universal/org-pages.ts'
import { type ReactNode, useCallback, useId, useRef, useState } from 'react'
import {
	useAppHotkeys,
	useFormatForDisplay,
	useHotkeys,
	type AppHotkeyId,
} from '@tanstack/react-hotkeys'
import { useRouter } from '@tanstack/react-router'
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import {
	resourceSearchOptions,
	visibleResourceSearchHits,
} from './resource-search.ts'
import { useJobCommands } from './job-commands.ts'
import type { SessionInfo } from '#client/session.ts'
import {
	searchCommands,
	searchCommunityCommands,
} from '#start/server/command-search'
import { toast } from '#client/toast.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { renderIcon } from '../components/icon.tsx'
import { appHotkeys, menuResultDigits } from './hotkeys.ts'
import { shouldOpenOnEnter } from './should-open-on-enter.ts'
import { commandCatalog } from './catalog.ts'
import { rankCommands, parseCommandQuery, type Command } from './model.ts'
import {
	readCommandHistory,
	readIncludeCommunityPackages,
	saveCommandHistory,
	saveIncludeCommunityPackages,
} from './preferences.ts'
import {
	dialogCss,
	rowCss,
	footerCss,
	pressedCss,
	compactSelectCss,
} from './styles.ts'
import { Button } from '../components/button.tsx'
import { Input, Select } from '../components/input.tsx'

export function CommandDialog({
	session,
	pathname,
	pageCommands,
	scopeLabel,
	onClose,
	onShortcuts,
}: {
	session: SessionInfo | null
	pathname: string
	pageCommands: Array<Command>
	scopeLabel?: string
	onClose: () => void
	/** Close the menu and open the keyboard shortcuts dialog. */
	onShortcuts: () => void
}) {
	const router = useRouter()
	const queryClient = useQueryClient()
	const shortcuts = useAppHotkeys()
	const formatForDisplay = useFormatForDisplay()
	const shortcutLabel = (id: AppHotkeyId) => {
		const { hotkey } = shortcuts[id]
		return hotkey ? formatForDisplay(hotkey) : ''
	}
	const resultShortcutLabels = menuResultDigits.map((digit) =>
		shortcutLabel(`menu.result${digit}`),
	)
	const dialog = useRef<HTMLDialogElement>(null)
	const input = useRef<HTMLInputElement>(null)
	const confirmationHeading = useRef<HTMLHeadingElement>(null)
	const list = useRef<HTMLDivElement>(null)
	const debounceTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
	const id = useId()
	const [query, setQuery] = useState('')
	const [slug, setSlug] = useState(
		() =>
			session?.organizations?.find(
				(org) => orgSlugFromPathname(pathname) === org.slug,
			)?.slug ?? session?.organizations?.find((org) => org.personal)?.slug,
	)
	const [index, setIndex] = useState(0)
	const [selectionId, setSelectionId] = useState<string | null>(null)
	const [actions, setActions] = useState<Command | null>(null)
	const [confirmation, setConfirmation] = useState<Command | null>(null)
	const [busy, setBusy] = useState(false)
	const busyRef = useRef(false)
	const pendingRef = useRef<{
		confirmation: Command | null
		active: Command | undefined
	}>({ confirmation: null, active: undefined })
	const [error, setError] = useState<string | null>(null)
	const historyKey = `kody:commands:v1:${session?.username ?? 'public'}`
	const [history, setHistory] = useState(() => readCommandHistory(historyKey))
	// Pinning re-ranks the visible rows locally. Only change server preferences
	// on the next search so pinning then pressing Enter keeps the active row.
	const [debounced, setDebounced] = useState('')
	const [searchHistory, setSearchHistory] = useState(history)
	const [favorites, setFavorites] = useState(false)
	const [includeCommunity, setIncludeCommunity] = useState(
		() => !session || readIncludeCommunityPackages(session.username),
	)
	const historyRef = useRef(history)
	const parsed = parseCommandQuery(query)
	const parsedDebounced = parseCommandQuery(debounced)
	const org = session?.organizations?.find((org) => org.slug === slug)
	const preferredIds = Object.entries(searchHistory)
		.filter(([id, use]) => use.pinned && id.includes(`:${slug}:`))
		.map(([id]) => id)
	const kinds = [
		'repository',
		'job',
		'credential',
		'memory',
		'workflow',
	] as const
	const searches = useQueries({
		queries: kinds.map((kind) => {
			const resourcePreferredIds = preferredIds
				.filter(
					(id) =>
						id.startsWith(`${kind}:${slug}:`) ||
						(kind === 'job' &&
							(id.startsWith(`run-job:${slug}:`) ||
								id.startsWith(`toggle-job:${slug}:`))),
				)
				.slice(0, 40)
			return {
				...resourceSearchOptions(
					queryClient,
					{
						username: session?.username,
						role: org?.role,
						personal: org?.personal,
						dialogId: id,
					},
					{
						orgSlug: slug ?? '',
						kind,
						mode:
							parsedDebounced.commandsOnly || parsedDebounced.kind === 'action'
								? 'actions'
								: parsedDebounced.kind
									? 'resources'
									: 'all',
						query: parsedDebounced.text.slice(0, 200),
						preferredIds: resourcePreferredIds,
					},
					searchCommands,
				),
				enabled: Boolean(
					!scopeLabel &&
					org &&
					org.role !== null &&
					(!parsedDebounced.commandsOnly || kind === 'job') &&
					(!parsedDebounced.kind ||
						parsedDebounced.kind === kind ||
						(parsedDebounced.kind === 'action' && kind === 'job')) &&
					(kind !== 'memory' || org.personal),
				),
			}
		}),
	})
	const showCommunity = Boolean(
		session &&
		!scopeLabel &&
		includeCommunity &&
		parsed.text &&
		!parsed.commandsOnly &&
		(!parsed.kind || parsed.kind === 'repository') &&
		query === debounced,
	)
	const community = useQuery({
		queryKey: [
			'community-command-search',
			session?.username,
			parsedDebounced.text,
		],
		queryFn: ({ signal }) =>
			searchCommunityCommands({
				data: { query: parsedDebounced.text },
				signal,
			}),
		enabled: showCommunity,
		gcTime: 60_000,
		retry: false,
	})
	const loading =
		!scopeLabel &&
		(query !== debounced ||
			searches.some((search) => search.isFetching) ||
			(showCommunity && community.isFetching))
	const failures = scopeLabel
		? []
		: [
				...searches.flatMap((search, i) =>
					search.isEnabled && search.isError ? [kinds[i]] : [],
				),
				...(showCommunity && community.isError ? ['Community packages'] : []),
			]
	const catalog = commandCatalog(session, slug, pathname)
	const copyPage: Command = {
		id: 'copy-page',
		title: 'Copy page link',
		kind: 'action',
		icon: 'link',
		context: true,
		run: async () => {
			await navigator.clipboard.writeText(location.href)
			toast.success('Link copied')
		},
	}
	const clearHistory: Command = {
		id: 'clear-history',
		title: 'Clear command history and favorites',
		kind: 'action',
		icon: 'refresh',
		confirm: 'Clear your command history and favorites on this browser?',
		run: () => {
			historyRef.current = {}
			saveCommandHistory(historyKey, {})
			setHistory({})
			setSearchHistory({})
		},
	}
	const resourceCommands = useJobCommands(
		!scopeLabel && org && org.role !== null
			? searches.flatMap((search, i) =>
					kinds[i] !== 'memory' || query === debounced
						? visibleResourceSearchHits(search)
						: [],
				)
			: [],
		slug,
	)
	const all = scopeLabel
		? pageCommands
		: [
				...catalog,
				...resourceCommands,
				...(slug ===
				(session?.organizations?.find(
					(item) => orgSlugFromPathname(pathname) === item.slug,
				)?.slug ?? session?.organizations?.find((item) => item.personal)?.slug)
					? pageCommands
					: []),
				copyPage,
				clearHistory,
			]
	const ranked = rankCommands(
		[...new Map(all.map((command) => [command.id, command])).values()],
		query,
		history,
	)
	const workspaceResults = (
		favorites ? ranked.filter((command) => history[command.id]?.pinned) : ranked
	).slice(0, 60)
	const communityResults = visibleResourceSearchHits({
		isEnabled: showCommunity,
		isSuccess: community.isSuccess,
		data: community.data,
	}).filter((command) => !favorites || history[command.id]?.pinned)
	const results = [...workspaceResults, ...communityResults]
	const selected = selectionId
		? results.find((command) => command.id === selectionId)
		: results[Math.min(index, Math.max(0, results.length - 1))]
	const rows: Array<Command> = actions
		? [
				{
					...actions,
					title:
						actions.kind === 'action' ? actions.title : `Open ${actions.title}`,
				},
				{
					id: 'pin',
					title: history[actions.id]?.pinned
						? 'Remove from favorites'
						: 'Add to favorites',
					kind: 'action',
					icon: 'star',
					run: () => {
						togglePin(actions)
						setActions(null)
					},
				},
				...(actions.href
					? [
							{
								id: 'copy',
								title: 'Copy link',
								kind: 'action' as const,
								icon: 'link' as const,
								run: async () => {
									await navigator.clipboard.writeText(
										new URL(actions.href!, location.origin).href,
									)
									toast.success('Link copied')
								},
							},
						]
					: []),
			]
		: results
	const active = selectionId
		? rows.find((command) => command.id === selectionId)
		: rows[Math.min(index, Math.max(0, rows.length - 1))]
	const activeId = active?.id
	if (selectionId === null && activeId) setSelectionId(activeId)
	// Enter/Open must read the selection at keypress time. Binding the Open
	// hotkey to the search input leaves it on a detached node after a mobile
	// reflow, and a closed-over `active` can be empty while the row is visible.
	pendingRef.current = { confirmation, active }
	function selectIndex(next: number) {
		setIndex(next)
		setSelectionId(rows[next]?.id ?? null)
	}
	function resetSelection() {
		setIndex(0)
		setSelectionId(null)
	}
	function updateQuery(value: string) {
		setQuery(value)
		clearTimeout(debounceTimer.current)
		debounceTimer.current = setTimeout(() => {
			setDebounced(value)
			setSearchHistory(historyRef.current)
		}, 180)
		resetSelection()
		setActions(null)
		setError(null)
	}
	function togglePin(command: Command) {
		setSelectionId(command.id)
		const previous = historyRef.current
		const next = {
			...previous,
			[command.id]: {
				count: previous[command.id]?.count ?? 0,
				lastUsed: previous[command.id]?.lastUsed ?? 0,
				pinned: !previous[command.id]?.pinned,
			},
		}
		historyRef.current = next
		saveCommandHistory(historyKey, next)
		setHistory(next)
	}

	async function execute(command: Command | undefined, confirmed = false) {
		if (!command || busyRef.current) return
		if (command.confirm && !confirmed) {
			setConfirmation(command)
			return
		}
		busyRef.current = true
		setBusy(true)
		setError(null)
		try {
			if (command.run) await command.run()
			else if (command.href) await router.navigate({ href: command.href })
			if (command.id !== 'clear-history' && command.id !== 'pin') {
				const next = {
					...historyRef.current,
					[command.id]: {
						...historyRef.current[command.id],
						count: (historyRef.current[command.id]?.count ?? 0) + 1,
						lastUsed: Date.now(),
					},
				}
				historyRef.current = next
				saveCommandHistory(historyKey, next)
			}
			if (command.id !== 'pin') onClose()
		} catch (failure) {
			setError(
				failure instanceof Error
					? failure.message
					: 'Could not complete this command. Try again.',
			)
			setConfirmation(null)
		} finally {
			busyRef.current = false
			setBusy(false)
		}
	}
	function submitPending(confirmed?: boolean) {
		const pending = pendingRef.current
		return execute(
			pending.confirmation ?? pending.active,
			confirmed ?? Boolean(pending.confirmation),
		)
	}
	function back() {
		if (busyRef.current) return
		if (confirmation) {
			setConfirmation(null)
			requestAnimationFrame(() => input.current?.focus())
		} else if (actions) {
			setActions(null)
			resetSelection()
		} else onClose()
	}
	useHotkeys(
		[
			{
				hotkey: appHotkeys['commands.open'],
				callback: back,
				options: { requireReset: true, ignoreInputs: 'auto' },
			},
			{
				hotkey: appHotkeys['menu.back'],
				callback: back,
			},
			{
				hotkey: appHotkeys['menu.next'],
				callback: () =>
					selectIndex(
						rows.length ? (rows.indexOf(active!) + 1) % rows.length : 0,
					),
				options: {
					target: input,
					enabled: !confirmation,
				},
			},
			{
				hotkey: appHotkeys['menu.previous'],
				callback: () =>
					selectIndex(
						rows.length
							? (rows.indexOf(active!) - 1 + rows.length) % rows.length
							: 0,
					),
				options: {
					target: input,
					enabled: !confirmation,
				},
			},
			{
				hotkey: appHotkeys['menu.open'],
				callback: (event: KeyboardEvent) => {
					if (!shouldOpenOnEnter(event.target, event.key)) return
					event.preventDefault()
					void submitPending(false)
				},
				options: {
					enabled: !confirmation && !busy,
					// Skip preventDefault until we know this Enter should Open, so
					// Favorites/Close/select keep their native action. The form still
					// submits Open if this listener misses after a reflow.
					preventDefault: false,
				},
			},
			{
				hotkey: appHotkeys['menu.confirm'],
				callback: () => void submitPending(),
				options: { enabled: !busy },
			},
			{
				hotkey: appHotkeys['menu.favorite'],
				callback: () => {
					if (selected) togglePin(selected)
				},
				options: {
					enabled: !confirmation,
				},
			},
			{
				hotkey: appHotkeys['menu.actions'],
				callback: () => {
					if (selected) {
						setActions(selected)
						resetSelection()
					}
				},
				options: {
					enabled: !actions && !confirmation,
				},
			},
			{
				hotkey: appHotkeys['menu.results'],
				callback: () => {
					setActions(null)
					resetSelection()
				},
				options: {
					enabled: Boolean(actions),
				},
			},
			...menuResultDigits.map((digit) => ({
				hotkey: appHotkeys[`menu.result${digit}`],
				callback: () => void execute(rows[digit - 1]),
				options: { enabled: !confirmation && !busy },
			})),
		],
		{ target: dialog, ignoreInputs: false, preventDefault: true },
	)
	const confirmationHeadingRef = useCallback(
		(node: HTMLHeadingElement | null) => {
			confirmationHeading.current = node
			if (node) node.focus()
		},
		// oxlint-disable-next-line react/exhaustive-deps -- refocus when the action list changes
		[actions],
	)
	const inputRef = useCallback(
		(node: HTMLInputElement | null) => {
			input.current = node
			if (node) node.focus()
		},
		// oxlint-disable-next-line react/exhaustive-deps -- refocus when the action list changes
		[actions],
	)
	const dialogRef = useCallback((node: HTMLDialogElement | null) => {
		dialog.current = node
		if (!node) return
		const previous = document.activeElement
		node.showModal()
		input.current?.focus()
		return () => {
			dialog.current = null
			clearTimeout(debounceTimer.current)
			// Ref cleanup runs before removal, so leave modal mode first.
			node.close()
			if (previous instanceof HTMLElement && previous.isConnected)
				previous.focus()
		}
	}, [])
	return (
		// oxlint-disable-next-line kody-custom/no-raw-dialog -- command palette owns its own combobox focus model.
		<dialog
			ref={dialogRef}
			aria-label={scopeLabel ?? 'Search and commands'}
			css={dialogCss}
			onCancel={(event) => {
				event.preventDefault()
				back()
			}}
			closedby="any"
		>
			{/* Native Enter submits Open; other controls are type=button. */}
			<form
				onSubmit={(event) => {
					event.preventDefault()
					void submitPending()
				}}
				css={{ display: 'contents' }}
			>
				{confirmation ? (
					<div css={[{ padding: spacing.lg }, stackCss('md')]}>
						<h2
							ref={confirmationHeadingRef}
							tabIndex={-1}
							css={{ fontSize: 18, margin: 0 }}
						>
							{confirmation.title}
						</h2>
						<p css={{ margin: 0 }}>{confirmation.confirm}</p>
						<Inline gap="sm">
							<Button
								type="submit"
								variant="secondary"
								size="xs"
								disabled={busy}
							>
								{busy ? 'Working…' : 'Confirm'}{' '}
								{shortcutLabel('menu.confirm') ? (
									<kbd>{shortcutLabel('menu.confirm')}</kbd>
								) : null}
							</Button>
							<Button
								type="button"
								variant="secondary"
								size="xs"
								disabled={busy}
								onClick={back}
							>
								Cancel
							</Button>
						</Inline>
					</div>
				) : (
					<>
						<div
							css={{
								display: 'flex',
								alignItems: 'center',
								gap: spacing.md,
								padding: `${spacing.md} ${spacing.lg}`,
								borderBottom: `1px solid ${colors.border}`,
							}}
						>
							{renderIcon('search', { size: '20px' })}
							<Input
								ref={inputRef}
								value={query}
								onChange={(event) => updateQuery(event.target.value)}
								placeholder={
									actions
										? `Actions for ${actions.title}`
										: (scopeLabel ?? 'Search Kody or type a command…')
								}
								aria-label={scopeLabel ?? 'Search Kody'}
								role="combobox"
								aria-expanded="true"
								aria-controls={`${id}-results`}
								aria-activedescendant={
									active ? `${id}-${rows.indexOf(active)}` : undefined
								}
								aria-autocomplete="list"
								autoComplete="off"
								maxLength={200}
							/>
							<Button
								type="button"
								variant="secondary"
								size="xs"
								onClick={back}
								aria-label="Close commands"
							>
								Esc
							</Button>
						</div>
						<div
							css={{
								display: 'flex',
								gap: spacing.sm,
								padding: `${spacing.sm} ${spacing.md}`,
								flexWrap: 'wrap',
								alignItems: 'center',
								borderBottom: `1px solid ${colors.border}`,
							}}
						>
							{actions ? (
								<Button
									type="button"
									variant="secondary"
									size="xs"
									onClick={() => {
										setActions(null)
										resetSelection()
									}}
								>
									Back
								</Button>
							) : (
								<>
									<Select
										aria-label="Search workspace"
										value={slug ?? ''}
										onChange={(event) => {
											setSlug(event.target.value)
											setSearchHistory(historyRef.current)
											resetSelection()
										}}
										css={compactSelectCss}
									>
										{session?.organizations?.map((org) => (
											<option key={org.slug} value={org.slug}>
												@{org.slug}
											</option>
										))}
										{!session ? <option value="">Kody</option> : null}
									</Select>
									<Button
										type="button"
										variant="secondary"
										size="xs"
										css={pressedCss}
										aria-pressed={favorites}
										onClick={() => {
											setFavorites((value) => !value)
											resetSelection()
										}}
									>
										Favorites
									</Button>
									<Button
										type="button"
										variant="secondary"
										size="xs"
										css={pressedCss}
										aria-pressed={parsed.commandsOnly}
										onClick={() =>
											updateQuery(
												parsed.commandsOnly
													? query.replace(/^\s*>\s*/, '')
													: `> ${query}`,
											)
										}
									>
										Commands
									</Button>
									{session && !scopeLabel ? (
										<Button
											type="button"
											variant="secondary"
											size="xs"
											css={pressedCss}
											aria-pressed={includeCommunity}
											onClick={() => {
												const next = !includeCommunity
												setIncludeCommunity(next)
												saveIncludeCommunityPackages(session.username, next)
												resetSelection()
											}}
										>
											Community packages
										</Button>
									) : null}
								</>
							)}
							<span
								role="status"
								css={{
									marginLeft: 'auto',
									fontSize: 12,
									color: colors.textMuted,
								}}
							>
								{loading
									? 'Searching…'
									: `${rows.length}${ranked.length > 60 ? '+' : ''} ${rows.length === 1 ? 'result' : 'results'}`}
							</span>
						</div>
						<div
							ref={list}
							id={`${id}-results`}
							role="listbox"
							aria-label={actions ? 'Actions' : 'Results'}
							css={{
								overflowY: 'auto',
								maxHeight: 'min(440px, 52dvh)',
								minHeight: 160,
								padding: spacing.sm,
							}}
						>
							{renderResultGroups(
								rows.map((command, i) => (
									<div
										key={command.id}
										id={`${id}-${i}`}
										role="option"
										tabIndex={-1}
										aria-selected={active?.id === command.id}
										ref={
											active?.id === command.id ? scrollIntoNearest : undefined
										}
										css={rowCss}
										onMouseMove={() => selectIndex(i)}
										onClick={() => void execute(command)}
									>
										<span
											css={{
												display: 'grid',
												placeItems: 'center',
												width: 34,
												height: 34,
												border: `1px solid ${colors.border}`,
												borderRadius: 8,
												flexShrink: 0,
											}}
										>
											{renderIcon(command.icon, { size: '17px' })}
										</span>
										<span css={{ minWidth: 0, flex: 1 }}>
											<span
												css={{
													display: 'block',
													fontWeight: 550,
													overflowWrap: 'anywhere',
												}}
											>
												{command.title}
												{history[command.id]?.pinned ? (
													<span
														aria-label="Favorite"
														css={{
															marginLeft: spacing.sm,
															color: colors.primary,
														}}
													>
														★
													</span>
												) : null}
											</span>
											<span
												css={{
													display: 'block',
													overflow: 'hidden',
													textOverflow: 'ellipsis',
													whiteSpace: 'nowrap',
													fontSize: 12,
													color: colors.textMuted,
												}}
											>
												{command.subtitle ?? command.href ?? ''}
											</span>
										</span>
										<span css={{ fontSize: 11, color: colors.textMuted }}>
											{command.kind}
										</span>
										{resultShortcutLabels[i] ? (
											<kbd
												css={{
													fontSize: 11,
													color: colors.textMuted,
													minWidth: 24,
													'@media (hover: none) and (pointer: coarse)': {
														display: 'none',
													},
												}}
											>
												{resultShortcutLabels[i]}
											</kbd>
										) : null}
									</div>
								)),
								actions ? rows.length : workspaceResults.length,
							)}
							{rows.length === 0 ? (
								<p css={{ padding: spacing.lg, color: colors.textMuted }}>
									{favorites
										? 'No matching favorites. Select a result and use Favorite to save it.'
										: loading
											? 'Searching your workspace…'
											: scopeLabel
												? 'No matching tools.'
												: 'No matches. Try a different name or switch workspaces.'}
								</p>
							) : null}
						</div>
						<div css={footerCss}>
							<span css={keyboardOnlyCss}>
								<Button
									type="button"
									variant="secondary"
									size="xs"
									onClick={onShortcuts}
								>
									Keyboard shortcuts
								</Button>
							</span>
							<span css={{ marginLeft: 'auto' }}>
								<span css={keyboardOnlyCss}>
									{[shortcutLabel('menu.previous'), shortcutLabel('menu.next')]
										.filter(Boolean)
										.join(' ')}
								</span>
							</span>
							<Button
								type="submit"
								variant="secondary"
								size="xs"
								disabled={!active || busy}
							>
								{busy ? 'Working…' : 'Open'}{' '}
								<span css={keyboardOnlyCss}>{shortcutLabel('menu.open')}</span>
							</Button>
							{!actions ? (
								<Button
									type="button"
									variant="secondary"
									size="xs"
									disabled={!selected}
									onClick={() => {
										if (selected) {
											setActions(selected)
											resetSelection()
										}
									}}
								>
									Actions{' '}
									<span css={keyboardOnlyCss}>
										{shortcutLabel('menu.actions')}
									</span>
								</Button>
							) : null}
						</div>
					</>
				)}
				{error ? (
					<p
						role="alert"
						css={{ padding: `0 ${spacing.lg}`, color: colors.text }}
					>
						{error}
					</p>
				) : null}
				{failures.length ? (
					<div
						role="status"
						css={{ padding: `${spacing.sm} ${spacing.lg}`, fontSize: 12 }}
					>
						Could not search {failures.join(', ')}.{' '}
						<Button
							type="button"
							variant="secondary"
							size="xs"
							onClick={() => {
								for (const search of searches)
									if (search.isError) void search.refetch()
								if (showCommunity && community.isError) void community.refetch()
							}}
						>
							Retry
						</Button>
					</div>
				) : null}
			</form>
		</dialog>
	)
}

function renderResultGroups(options: Array<ReactNode>, workspaceCount: number) {
	if (options.length === workspaceCount) return options
	return (
		<>
			{options.slice(0, workspaceCount)}
			<div role="group" aria-label="Community">
				<div
					aria-hidden="true"
					css={{
						padding: `${spacing.sm} ${spacing.md}`,
						borderTop: `1px solid ${colors.border}`,
						color: colors.textMuted,
						fontSize: 12,
						fontWeight: 600,
					}}
				>
					Community
				</div>
				{options.slice(workspaceCount)}
			</div>
		</>
	)
}

function scrollIntoNearest(node: HTMLElement | null) {
	node?.scrollIntoView({ block: 'nearest' })
}

/** Hidden on touch-only devices, where there is no keyboard to use. */
const keyboardOnlyCss = {
	display: 'contents',
	'@media (hover: none) and (pointer: coarse)': { display: 'none' },
} as const
