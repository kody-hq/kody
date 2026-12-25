/** @jsxImportSource @emotion/react */
import { Global } from '@emotion/react'
import { useRef, useState } from 'react'
import { useLayoutMeasure } from '../lib/primitives.ts'
import { SiteLink } from '../components/site-link.tsx'
import { useHydrated } from '../components/use-hydrated.ts'
import type { FileMetadata } from '#universal/files.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'

type BreadcrumbEntry = Pick<FileMetadata, 'id' | 'name' | 'parentId'>

const separator = (
	<svg
		aria-hidden="true"
		width="14"
		height="14"
		viewBox="0 0 16 16"
		fill="none"
		css={{
			display: 'block',
			alignSelf: 'center',
			flexShrink: 0,
			color: colors.textMuted,
		}}
	>
		<path
			d="m6 3.5 4.5 4.5L6 12.5"
			stroke="currentColor"
			strokeWidth="1.5"
			strokeLinecap="round"
			strokeLinejoin="round"
		/>
	</svg>
)

// Below this width the header wraps its toolbar onto a second row, so the
// path keeps the first row and leaves room for the two icon buttons beside it.
const narrowHeader = '(max-width: 600px)'
const narrowReserve = 80

export function workspaceFileAncestors(
	entry: BreadcrumbEntry | undefined,
	filesById: ReadonlyMap<string, BreadcrumbEntry>,
) {
	const ancestors: Array<BreadcrumbEntry> = []
	const seen = new Set<string>()
	let current = entry
	while (current && !seen.has(current.id)) {
		seen.add(current.id)
		ancestors.unshift(current)
		current = current.parentId ? filesById.get(current.parentId) : undefined
	}
	return ancestors
}

export function WorkspaceBreadcrumbs({
	files,
	directory,
	orgSlug,
	itemHref,
	collection,
	rootHref = `/@${orgSlug}/-/files`,
}: {
	files: Array<BreadcrumbEntry>
	directory?: BreadcrumbEntry
	orgSlug: string
	rootHref?: string
	itemHref?: (id: string) => string
	collection?: { name: string; href: string }
}) {
	const ancestors = workspaceFileAncestors(
		directory,
		new Map(files.map((file) => [file.id, file])),
	)
	const crumbs = [
		{ id: 'root', name: 'Files', href: rootHref },
		...(collection ? [{ id: 'collection', ...collection }] : []),
		...ancestors.map((file) => ({
			id: file.id,
			name: file.name,
			href: itemHref?.(file.id) ?? `/@${orgSlug}/-/files?file=${file.id}`,
		})),
	]
	const host = useRef<HTMLElement>(null)
	const measure = useRef<HTMLSpanElement>(null)
	const [start, setStart] = useState(1)
	const key = crumbs.map((crumb) => `${crumb.id}:${crumb.name}`).join('|')
	// Collapsing crumbs while the server markup is still being adopted leaves
	// the client expecting an ellipsis the server never rendered.
	const hydrated = useHydrated()
	useLayoutMeasure(() => {
		const element = host.current
		const sizing = measure.current
		if (!hydrated || !element?.parentElement || !sizing) return
		const update = () => {
			const widths = Array.from(
				sizing.children,
				(child) => child.getBoundingClientRect().width,
			)
			const header = element.parentElement!
			const headerStyle = getComputedStyle(header)
			const row =
				header.clientWidth -
				parseFloat(headerStyle.paddingInlineStart) -
				parseFloat(headerStyle.paddingInlineEnd)
			// In a header that keeps one row the toolbar beside the path does not
			// shrink, so the path gets what the toolbar leaves, up to half the row.
			let beside = 0
			for (const item of header.children) {
				if (item === element) continue
				beside += parseFloat(headerStyle.columnGap) || 0
				// A growing spacer only holds the room the path leaves free.
				if (getComputedStyle(item).flexGrow === '0')
					beside += item.getBoundingClientRect().width
			}
			const budget = matchMedia(narrowHeader).matches
				? row - narrowReserve
				: headerStyle.flexWrap === 'nowrap'
					? Math.min(row * 0.5, row - beside)
					: row * 0.5
			// A separator is its 14px chevron with the row gap on both sides.
			const gap = parseFloat(getComputedStyle(sizing).columnGap) || 0
			const step = 14 + gap * 2
			const collapsed = step + 16
			let first = widths.length - 1
			let used = (widths[0] ?? 0) + (widths[first] ?? 0) + step
			while (
				first > 1 &&
				used + widths[first - 1]! + step + (first > 2 ? collapsed : 0) <= budget
			) {
				used += widths[--first]! + step
			}
			setStart(Math.max(1, first))
		}
		update()
		const header = element.parentElement
		const observer = new ResizeObserver(update)
		// Toolbar items mount and resize after the path does.
		const watch = () => {
			observer.disconnect()
			observer.observe(header)
			observer.observe(sizing)
			for (const item of header.children)
				if (item !== element) observer.observe(item)
		}
		watch()
		const items = new MutationObserver(watch)
		items.observe(header, { childList: true })
		return () => {
			observer.disconnect()
			items.disconnect()
		}
	}, [key, hydrated])
	const visible = [crumbs[0]!, ...crumbs.slice(start)]
	return (
		<nav
			ref={host}
			aria-label="Folder path"
			css={{
				position: 'relative',
				maxWidth: '50%',
				[`@media ${narrowHeader}`]: {
					maxWidth: `calc(100% - ${narrowReserve}px)`,
				},
				minWidth: 0,
				flexShrink: 1,
				fontSize: 16,
				fontWeight: 650,
				lineHeight: 1.25,
			}}
		>
			<Global
				styles={{
					'::view-transition-group(*)': {
						animationDuration: '240ms',
						animationTimingFunction: 'cubic-bezier(.2,.8,.2,1)',
					},
					'@media (prefers-reduced-motion: reduce)': {
						'::view-transition-group(*)': { animationDuration: '0s' },
					},
				}}
			/>
			<span
				ref={measure}
				aria-hidden
				css={{
					position: 'absolute',
					visibility: 'hidden',
					pointerEvents: 'none',
					whiteSpace: 'nowrap',
					display: 'flex',
					columnGap: spacing.sm,
				}}
			>
				{crumbs.map((crumb) => (
					<span key={crumb.id}>{crumb.name}</span>
				))}
			</span>
			<h1
				css={{
					margin: 0,
					font: 'inherit',
					display: 'flex',
					alignItems: 'baseline',
					minWidth: 0,
					gap: spacing.sm,
				}}
			>
				{visible.map((crumb, index) => (
					<span
						key={crumb.id}
						css={{
							display: 'flex',
							alignItems: 'baseline',
							gap: spacing.sm,
							minWidth: 0,
							flexShrink: index === visible.length - 1 ? 1 : 0,
						}}
					>
						{index > 0 && separator}
						{index === 1 && start > 1 && (
							<>
								<span
									title={crumbs
										.slice(1, start)
										.map((item) => item.name)
										.join(' / ')}
									css={{ color: colors.textMuted }}
								>
									…
								</span>
								{separator}
							</>
						)}
						<span
							css={{
								minWidth: 0,
								overflow: 'hidden',
								textOverflow: 'ellipsis',
								whiteSpace: 'nowrap',
								viewTransitionName: `folder-crumb-${crumb.id}`,
							}}
						>
							{crumb.id ===
							(directory?.id ?? (collection ? 'collection' : 'root')) ? (
								<span aria-current="page" title={crumb.name}>
									{crumb.name}
								</span>
							) : crumb.href === '#' ? (
								<span>{crumb.name}</span>
							) : (
								<SiteLink
									href={crumb.href}
									css={{
										color: colors.text,
										textDecoration: 'underline',
										textUnderlineOffset: 3,
										textDecorationColor: colors.textMuted,
										'&:hover': { textDecorationColor: 'currentColor' },
									}}
								>
									{crumb.name}
								</SiteLink>
							)}
						</span>
					</span>
				))}
			</h1>
		</nav>
	)
}
