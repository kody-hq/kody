/** @jsxImportSource @emotion/react */
import { memo, useMemo, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual'
import { downloadBlob } from '#client/download-blob.ts'
import { buildsHref, type BuildView } from '#universal/builds.ts'
import {
	colors,
	mq,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { useLayoutMeasure } from '../lib/primitives.ts'
import { useHydrated } from '../components/use-hydrated.ts'
import { CopyTextButton } from '../components/copy-text-button.tsx'
import { SiteLink } from '../components/site-link.tsx'
import { TextLink } from '../components/text-link.tsx'
import { Button } from '../components/button.tsx'
import { Input } from '../components/input.tsx'
import { renderIcon } from '../components/icon.tsx'
import {
	logText,
	searchLog,
	type BuildLine,
	type BuildRun,
} from './build-pipeline.ts'
import { BuildSourceLink, mono, muted, row, stack } from './build-ui.tsx'

type Props = {
	lines: Array<BuildLine>
	run: BuildRun
	orgSlug: string
	view: BuildView
	stageName?: string
	canSeeLogs: boolean
	missingOutput: boolean
}

const logLineHeight = 23
const ink = {
	text: '#e2e8f0',
	muted: '#a1b1c5',
	info: '#9ecaff',
	warn: '#f7cc79',
	error: '#ffa8a8',
	pass: '#83e5b4',
}
const isProblem = (line: BuildLine) =>
	line.level === 'error' || line.level === 'warn'

function highlight(value: string, term: string): ReactNode {
	if (!term) return value
	const text = value.toLowerCase()
	const parts: Array<ReactNode> = []
	let start = 0
	let at = text.indexOf(term)
	while (at >= 0) {
		parts.push(
			value.slice(start, at),
			<mark
				key={at}
				css={{ color: '#10151c', background: ink.warn, borderRadius: 2 }}
			>
				{value.slice(at, at + term.length)}
			</mark>,
		)
		start = at + term.length
		at = text.indexOf(term, start)
	}
	parts.push(value.slice(start))
	return parts
}

export const BuildLog = memo(function BuildLog({
	lines,
	run,
	orgSlug,
	view,
	stageName,
	canSeeLogs,
	missingOutput,
}: Props) {
	const navigate = useNavigate()
	const [selectEnd, setSelectEnd] = useState(false)
	const [term, setTerm] = useState('')
	const [match, setMatch] = useState(0)
	const [issues, setIssues] = useState(false)
	const executor = canSeeLogs && !!view.executor
	const [previousLine, setPreviousLine] = useState(view.line)
	if (previousLine !== view.line) {
		setPreviousLine(view.line)
		setSelectEnd(false)
		if (view.line) {
			setTerm('')
			setMatch(0)
			setIssues(false)
		}
	}
	const [wrap, setWrap] = useState(true)
	const [time, setTime] = useState(true)
	const [pausedAt, setPausedAt] = useState<number | null>(
		view.line || !run.active ? (lines.at(-1)?.number ?? 0) : null,
	)
	const [focused, setFocused] = useState<number | null>(null)
	const pane = useRef<HTMLDivElement>(null)
	const section = useRef<HTMLElement>(null)
	const scoped = useMemo(
		() =>
			stageName ? lines.filter((line) => line.stage === view.stage) : lines,
		[lines, view.stage, stageName],
	)
	const output = useMemo(() => scoped.filter((line) => line.executor), [scoped])
	const stageLines = executor ? output : scoped
	const following = pausedAt == null
	const unseen =
		pausedAt == null
			? 0
			: stageLines.reduce((n, line) => n + Number(line.number > pausedAt), 0)
	function setFollowing(value: boolean) {
		setPausedAt(value ? null : (pausedAt ?? lines.at(-1)?.number ?? 0))
	}
	const problems = useMemo(() => stageLines.filter(isProblem), [stageLines])
	const visible = issues ? problems : stageLines
	const needle = term.trim().toLowerCase()
	const matches = useMemo(() => searchLog(visible, needle), [visible, needle])
	const current = matches.length ? match % matches.length : 0
	const target = needle
		? (matches[current] ?? -1)
		: view.line
			? visible.findIndex((line) => line.number === view.line)
			: -1
	const anchor = !needle && !issues && view.line ? target : -1
	const endpoint =
		anchor >= 0 && view.endLine
			? visible.findIndex((line) => line.number === view.endLine)
			: anchor
	const hasSelection = anchor >= 0 && endpoint >= 0
	const first = Math.min(anchor, endpoint)
	const last = Math.max(anchor, endpoint)
	const range = hasSelection && first !== last
	const selection = useMemo(
		() => (hasSelection ? visible.slice(first, last + 1) : []),
		[visible, first, last, hasSelection],
	)
	const follow = following && !needle && !issues && !view.line
	const hydrated = useHydrated()
	// The server and the first client render use the same fixed slice.
	// Measuring a wrapped line during hydration can otherwise change the
	// virtual range before React has adopted all the server rows.
	const long = visible.length > 150
	const virtualized = long && hydrated
	const pendingFocus = useRef<number | null>(null)
	const focusIndex =
		focused == null ? -1 : visible.findIndex((l) => l.number === focused)
	// oxlint-disable-next-line react/incompatible-library -- The virtualizer manages its own measurement cache and must stay outside compiler memoization.
	const virtual = useVirtualizer({
		enabled: virtualized,
		count: visible.length,
		getScrollElement: () => pane.current,
		initialRect: { width: 960, height: 600 },
		estimateSize: () => logLineHeight,
		overscan: 12,
		getItemKey: (index) => visible[index]!.number,
		rangeExtractor: (range) => {
			const items = defaultRangeExtractor(range)
			if (focusIndex >= 0 && !items.includes(focusIndex))
				return [...items, focusIndex].sort((a, b) => a - b)
			return items
		},
	})
	function go(index: number, align: 'center' | 'end') {
		const parent = pane.current
		if (!parent || index < 0) return
		if (virtualized) {
			virtual.scrollToIndex(index, { align })
		} else if (align === 'end') parent.scrollTop = parent.scrollHeight
		else {
			const line = parent.querySelector<HTMLElement>(
				'[data-index="' + index + '"]',
			)
			if (line)
				parent.scrollTop =
					line.offsetTop - (parent.clientHeight - line.offsetHeight) / 2
		}
	}
	useLayoutMeasure(() => {
		if (virtualized) virtual.measure()
	}, [wrap, time, virtualized, issues, view.log, executor])
	useLayoutMeasure(() => {
		if (target >= 0) go(target, 'center')
		else if (pane.current && !follow) pane.current.scrollTop = 0
	}, [target, view.line, needle, issues, wrap, time, virtualized, executor])
	useLayoutMeasure(() => {
		if (follow) go(visible.length - 1, 'end')
	}, [follow, visible.length, wrap, time, virtualized, view.log])
	useLayoutMeasure(() => {
		if (
			!hydrated ||
			!section.current ||
			(!view.line && !stageName && !view.log)
		)
			return
		const bounds = section.current.getBoundingClientRect()
		if (bounds.top < 0 || bounds.bottom > window.innerHeight)
			section.current.scrollIntoView({ block: 'start' })
	}, [view.line, stageName, hydrated, view.log])
	useLayoutMeasure(() => {
		const index = pendingFocus.current
		if (index == null || visible[index]?.number !== focused) return
		const element = pane.current?.querySelector<HTMLElement>(
			'[data-index="' + index + '"] a',
		)
		if (!element) return
		pendingFocus.current = null
		element.focus({ preventScroll: true })
	}, [focused, visible])
	function focusLine(index: number) {
		const number = visible[index]?.number
		if (number == null) return
		setFollowing(false)
		pendingFocus.current = index
		setFocused(number)
		go(index, 'center')
	}
	function move(direction: number) {
		if (matches.length)
			setMatch((current + direction + matches.length) % matches.length)
	}
	function resume() {
		setIssues(false)
		search('')
		setFollowing(true)
	}
	function search(value: string) {
		setTerm(value)
		setMatch(0)
		if (value) setFollowing(false)
	}
	const link = (line?: number, endLine?: number) =>
		buildsHref(orgSlug, { ...view, line, endLine }, run.id)
	const selectionName = range
		? 'lines ' + selection[0]!.number + ' to ' + selection.at(-1)!.number
		: 'line ' + view.line
	const selectionLink = link(view.line, view.endLine)
	function extend(to: number, from = view.line) {
		setSelectEnd(false)
		setFollowing(false)
		setIssues(false)
		search('')
		void navigate({
			href: link(from ?? to, to),
			resetScroll: false,
			replace: !!view.endLine,
		})
	}
	const items = virtualized ? virtual.getVirtualItems() : null
	const firstVisible =
		items?.find((item) => item.end > (virtual.scrollOffset ?? 0))?.index ?? 0
	const tabIndex =
		focusIndex >= 0
			? focusIndex
			: target >= 0 && (!items || items.some((item) => item.index === target))
				? target
				: firstVisible
	const selected = target >= 0 ? visible[target]?.number : null
	const toolbar = (
		<>
			{canSeeLogs && (run.active || output.length > 0 || executor) ? (
				<Button
					variant={executor ? 'secondary' : 'ghost'}
					size="xs"
					aria-pressed={executor}
					title="Show only executor output"
					onClick={() => {
						setIssues(false)
						setMatch(0)
						if (!follow) setPausedAt(lines.at(-1)?.number ?? 0)
						void navigate({
							href: buildsHref(
								orgSlug,
								{
									...view,
									line: undefined,
									endLine: undefined,
									executor: !executor,
								},
								run.id,
							),
							resetScroll: false,
							replace: true,
						})
					}}
				>
					{renderIcon('terminal')}Executor
				</Button>
			) : null}
			<Button
				variant={issues ? 'secondary' : 'ghost'}
				size="xs"
				aria-pressed={issues}
				disabled={!problems.length && !issues}
				onClick={() => {
					setIssues(!issues)
					setMatch(0)
					setFollowing(false)
				}}
				title={
					problems.length
						? 'Show only errors and warnings (' +
							problems.length +
							(problems.length === 1 ? ' line)' : ' lines)')
						: 'Show only errors and warnings'
				}
			>
				{renderIcon('warning-triangle')}Issues
			</Button>
			<Button
				variant={wrap ? 'secondary' : 'ghost'}
				size="xs"
				aria-pressed={wrap}
				onClick={() => setWrap(!wrap)}
			>
				{renderIcon('text-wrap')}Wrap
			</Button>
			{stageLines.some((line) => line.at) ? (
				<Button
					variant={time ? 'secondary' : 'ghost'}
					size="xs"
					aria-pressed={time}
					title={time ? 'Hide UTC timestamps' : 'Show UTC timestamps'}
					aria-label="UTC timestamps"
					onClick={() => setTime(!time)}
				>
					{renderIcon('clock')}UTC
				</Button>
			) : null}
		</>
	)
	return (
		<section
			ref={section}
			css={{ ...stack, gap: spacing.sm, scrollMarginBlock: spacing.lg }}
			aria-label="Build log"
		>
			<div css={row}>
				<h2 css={{ margin: 0, fontSize: typography.fontSize.base }}>
					{run.active ? 'Live log' : 'Build log'}
				</h2>
				{stageName ? (
					<>
						<span css={muted}>{stageName}</span>
						<TextLink
							resetScroll={false}
							href={buildsHref(
								orgSlug,
								{
									...view,
									line: undefined,
									endLine: undefined,
									stage: undefined,
								},
								run.id,
							)}
						>
							All stages
						</TextLink>
					</>
				) : null}
				<div css={{ flex: 1 }} />
				<TextLink
					resetScroll={false}
					href={buildsHref(orgSlug, { ...view, log: !view.log }, run.id)}
				>
					{view.log ? 'Show pipeline' : 'Expand log'}
				</TextLink>
				{run.active && view.line ? (
					<Button
						href={link()}
						resetScroll={false}
						variant="secondary"
						size="xs"
						onClick={resume}
					>
						{renderIcon('play')}Follow log
					</Button>
				) : !run.active && unseen && !needle && !view.line && !issues ? (
					<Button size="xs" variant="secondary" onClick={resume}>
						{renderIcon('chevron-down')} Show {unseen} new{' '}
						{unseen === 1 ? 'line' : 'lines'}
					</Button>
				) : run.active ? (
					<Button
						variant="secondary"
						size="xs"
						aria-pressed={follow}
						onClick={() => (follow ? setFollowing(false) : resume())}
					>
						{renderIcon(follow ? 'pause' : 'play')}
						{follow
							? 'Pause scrolling'
							: unseen
								? 'Follow log (' + unseen + ' new)'
								: 'Follow log'}
					</Button>
				) : null}
				<Button
					variant="secondary"
					size="xs"
					disabled={executor ? !output.length : !lines.length}
					title={
						executor
							? 'Download executor output'
							: 'Download the full build log'
					}
					onClick={() =>
						downloadBlob(
							new Blob([logText(executor ? output : lines) + '\n'], {
								type: 'text/plain',
							}),
							run.id + (executor ? '-executor.log' : '.log'),
						)
					}
				>
					Download log
				</Button>
			</div>
			<div css={row}>
				<div
					css={{
						...row,
						flexWrap: 'nowrap',
						gap: spacing.xs,
						flex: '1 1 230px',
						[mq.mobile]: { flexBasis: '100%' },
					}}
				>
					<Input
						size="sm"
						type="search"
						aria-label="Search log"
						placeholder="Search log"
						spellCheck={false}
						css={{ minWidth: 0, flex: 1 }}
						onKeyDown={(e) => {
							if (e.key === 'Enter') {
								e.preventDefault()
								move(e.shiftKey ? -1 : 1)
							}
							if (e.key === 'Escape') {
								e.preventDefault()
								search('')
							}
						}}
						value={term}
						onChange={(e) => search(e.currentTarget.value)}
					/>
					{needle ? (
						<>
							<span
								role="status"
								css={{ ...muted, fontVariantNumeric: 'tabular-nums' }}
							>
								{matches.length
									? current + 1 + ' of ' + matches.length
									: 'No matches'}
							</span>
							<Button
								variant="ghost"
								size="xs"
								iconOnly
								aria-label="Previous match"
								title="Previous match (Shift + Enter)"
								disabled={!matches.length}
								onClick={() => move(-1)}
							>
								{renderIcon('chevron-up')}
							</Button>
							<Button
								variant="ghost"
								size="xs"
								iconOnly
								aria-label="Next match"
								title="Next match (Enter)"
								disabled={!matches.length}
								onClick={() => move(1)}
							>
								{renderIcon('chevron-down')}
							</Button>
						</>
					) : null}
				</div>
				{toolbar}
			</div>
			{missingOutput || (view.executor && !canSeeLogs) ? (
				<div css={muted}>
					{canSeeLogs
						? 'Some executor output expired after 24 hours.'
						: 'You need job:read to see executor output.'}
				</div>
			) : null}
			{hasSelection ? (
				<div key="selection" css={{ ...row, gap: spacing.sm }}>
					<CopyTextButton
						size="sm"
						variant="ghost"
						idleLabel={'Copy link to ' + selectionName}
						value={
							typeof window === 'undefined'
								? selectionLink
								: new URL(selectionLink, window.location.origin).href
						}
					/>
					<CopyTextButton
						size="sm"
						variant="ghost"
						idleLabel={range ? 'Copy lines' : 'Copy line'}
						value={logText(selection)}
					/>
					{!range && stageLines.length > 1 ? (
						<Button
							size="xs"
							variant={selectEnd ? 'secondary' : 'ghost'}
							title="Choose the last line or Shift-click a line number"
							aria-pressed={selectEnd}
							onClick={() => setSelectEnd(!selectEnd)}
						>
							{selectEnd ? 'Choose a line number' : 'Select range'}
						</Button>
					) : null}
					{selection[0]?.level === 'error' ? (
						<BuildSourceLink
							orgSlug={orgSlug}
							run={run}
							text={selection[0].text}
						/>
					) : null}
					<TextLink resetScroll={false} href={link()}>
						{range ? 'Clear range' : 'Clear line'}
					</TextLink>
				</div>
			) : null}
			{view.line && !needle && !issues && !hasSelection ? (
				<div role="status" css={muted}>
					Line {target < 0 ? view.line : view.endLine} is unavailable.{' '}
					<TextLink href={link()} resetScroll={false}>
						Clear line
					</TextLink>
				</div>
			) : null}
			<div
				key="output"
				ref={pane}
				role="log"
				aria-live="off"
				aria-label="Build output"
				// oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Arrow and page keys scroll this log independently.
				tabIndex={0}
				onScroll={(e) => {
					const node = e.currentTarget
					if (
						follow &&
						node.scrollTop + node.clientHeight < node.scrollHeight - 16
					)
						setFollowing(false)
				}}
				css={{
					...mono,
					position: 'relative',
					background: '#101720',
					color: ink.text,
					lineHeight: logLineHeight + 'px',
					overflow: 'auto',
					'--log-height': view.log
						? 'max(280px,calc(100dvh - 210px))'
						: 'min(60vh, 600px)',
					[mq.mobile]: {
						'--log-height': view.log
							? 'max(240px,calc(100dvh - 270px))'
							: '60dvh',
					},
					maxHeight: 'var(--log-height)',
					// When following the tail, leave room for the bottom padding and
					// whole lines so the top row doesn't start halfway through a glyph.
					'@supports (height: round(up, 1px, 1px))': {
						maxHeight: `calc(round(up, var(--log-height), ${logLineHeight}px) + ${spacing.sm})`,
					},
					paddingBlock: spacing.sm,
					borderRadius: radius.md,
					overscrollBehavior: 'contain',
					colorScheme: 'dark',
					tabSize: 4,
					'&:focus-visible': {
						outline: '2px solid ' + colors.primary,
						outlineOffset: 2,
					},
				}}
			>
				{visible.length ? (
					<div
						css={{
							minWidth: '100%',
							position: 'relative',
							height: virtualized ? virtual.getTotalSize() : undefined,
						}}
					>
						{(
							items ??
							(long ? visible.slice(0, 32) : visible).map((line, index) => ({
								index,
								key: line.number,
								start: 0,
							}))
						).map((item) => {
							const line = visible[item.index]!
							const currentLine = selected === line.number
							const active =
								currentLine ||
								(range && item.index >= first && item.index <= last)
							const shade =
								line.level === 'error'
									? '#371f29'
									: line.level === 'warn'
										? '#302b1e'
										: 'transparent'
							return (
								<div
									key={item.key}
									data-index={item.index}
									ref={virtualized ? virtual.measureElement : undefined}
									style={
										virtualized
											? {
													position: 'absolute',
													top: 0,
													left: 0,
													transform: 'translateY(' + item.start + 'px)',
												}
											: undefined
									}
									css={{
										display: 'flex',
										alignItems: 'baseline',
										gap: spacing.md,
										boxSizing: 'border-box',
										minWidth: '100%',
										width: wrap ? '100%' : 'max-content',
										paddingInline: spacing.sm,
										background: active ? '#243d5c' : shade,
										borderLeft:
											'3px solid ' + (active ? ink.info : 'transparent'),
										'&:hover': { background: active ? '#243d5c' : '#233144' },
										[mq.mobile]: { gap: spacing.sm, paddingInline: spacing.xs },
									}}
								>
									<SiteLink
										aria-label={'Link to line ' + line.number}
										aria-current={currentLine ? 'location' : undefined}
										title={
											hasSelection
												? 'Shift-click to extend the selection to line ' +
													line.number
												: 'Link to line ' + line.number
										}
										tabIndex={item.index === tabIndex ? 0 : -1}
										href={link(line.number)}
										preload={false}
										resetScroll={false}
										onFocus={() => setFocused(line.number)}
										onBlur={() => {
											if (pendingFocus.current == null) setFocused(null)
										}}
										onKeyDown={(e) => {
											if (e.metaKey || e.altKey || e.ctrlKey) return
											const index =
												e.key === 'ArrowDown'
													? item.index + 1
													: e.key === 'ArrowUp'
														? item.index - 1
														: e.key === 'Home'
															? 0
															: e.key === 'End'
																? visible.length - 1
																: null
											if (index !== null) {
												e.preventDefault()
												const next = visible[index]
												if (next && e.shiftKey)
													extend(next.number, view.line ?? line.number)
												focusLine(index)
											}
										}}
										onClick={(event) => {
											if (event.ctrlKey || event.altKey || event.metaKey) return
											if ((event.shiftKey || selectEnd) && hasSelection) {
												event.preventDefault()
												extend(line.number)
												return
											}
											setFollowing(false)
											// Clear filters together with the new URL. Clearing first
											// can scroll a virtualized log back to the old selection
											// and unmount the link that just received focus.
											if (line.number === view.line) {
												setIssues(false)
												search('')
											}
										}}
										css={{
											color: active ? ink.text : ink.muted,
											userSelect: 'none',
											textDecoration: 'none',
											flex:
												'0 0 ' +
												Math.max(2, String(lines.at(-1)?.number ?? 0).length) +
												'ch',
											textAlign: 'right',
											'&:hover': { textDecoration: 'underline' },
											'&:focus-visible': {
												outline: '2px solid ' + ink.info,
												outlineOffset: 1,
												borderRadius: 2,
											},
										}}
									>
										{line.number}
									</SiteLink>
									{time ? (
										<span
											css={{
												color: ink.muted,
												flex: '0 0 8ch',
												userSelect: 'none',
												[mq.mobile]: { display: 'none' },
											}}
											title={line.at ?? undefined}
										>
											{line.at?.slice(11, 19)}
										</span>
									) : null}
									<span
										css={{
											whiteSpace: wrap ? 'pre-wrap' : 'pre',
											overflowWrap: wrap ? 'anywhere' : 'normal',
											minWidth: 0,
										}}
									>
										{time && line.at ? (
											<span
												title={line.at}
												css={{
													display: 'none',
													[mq.mobile]: {
														display: 'inline',
														color: ink.muted,
														userSelect: 'none',
													},
												}}
											>
												{line.at.slice(11, 19)}
												{'  '}
											</span>
										) : null}
										{line.label ? (
											<span css={{ color: ink[line.level], fontWeight: 500 }}>
												{highlight(line.label, needle)}
												{'  '}
											</span>
										) : null}
										{highlight(line.text, needle)}
									</span>
								</div>
							)
						})}
					</div>
				) : (
					<div css={{ padding: spacing.md, color: ink.muted }}>
						{issues
							? 'No errors or warnings.'
							: run.active
								? executor
									? 'Waiting for executor output.'
									: 'Waiting for output.'
								: stageName && executor
									? 'No executor output for this stage.'
									: 'No log lines retained for this run.'}
					</div>
				)}
			</div>
		</section>
	)
})
