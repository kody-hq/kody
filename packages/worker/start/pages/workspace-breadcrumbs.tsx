import { css } from '@tokenami/css'
import { useRef, useState } from 'react'
import { useLayoutMeasure } from '../lib/primitives.ts'
import { SiteLink } from '../components/site-link.tsx'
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
		{...css({
			'--display': 'block',
			'--align-self': 'center',
			'--flex-shrink': 0,
			'--color': colors.textMuted,
		})}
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
	useLayoutMeasure(() => {
		const element = host.current
		const sizing = measure.current
		if (!element?.parentElement || !sizing) return
		const update = () => {
			const widths = Array.from(
				sizing.children,
				(child) => child.getBoundingClientRect().width,
			)
			const budget = element.parentElement!.clientWidth * 0.5
			let first = widths.length - 1
			let used = (widths[0] ?? 0) + (widths[first] ?? 0) + 22
			while (
				first > 1 &&
				used + widths[first - 1]! + 22 + (first > 2 ? 44 : 0) <= budget
			) {
				used += widths[--first]! + 22
			}
			setStart(Math.max(1, first))
		}
		update()
		const observer = new ResizeObserver(update)
		observer.observe(element.parentElement)
		observer.observe(sizing)
		return () => observer.disconnect()
	}, [key])
	const visible = [crumbs[0]!, ...crumbs.slice(start)]
	return (
		<nav
			ref={host}
			aria-label="Folder path"
			data-workspace-breadcrumbs
			{...css({
				'--position': 'relative',
				'--max-width': '50%',
				'--min-width': '0',
				'--flex-shrink': 1,
				'--font-size': '16px',
				'--font-weight': 650,
				'--line-height': 1.25,
			})}
		>
			<span
				ref={measure}
				aria-hidden
				{...css({
					'--position': 'absolute',
					'--visibility': 'hidden',
					'--pointer-events': 'none',
					'--white-space': 'nowrap',
					'--display': 'flex',
				})}
			>
				{crumbs.map((crumb) => (
					<span key={crumb.id}>{crumb.name}</span>
				))}
			</span>
			<h1
				{...css({
					'--margin': 0,
					'--display': 'flex',
					'--align-items': 'baseline',
					'--min-width': '0',
					'--gap': spacing.sm,
				})}
			>
				{visible.map((crumb, index) => (
					<span
						key={crumb.id}
						{...css({
							'--display': 'flex',
							'--align-items': 'baseline',
							'--gap': spacing.sm,
							'--min-width': '0',
							'--flex-shrink': index === visible.length - 1 ? 1 : 0,
						})}
					>
						{index > 0 && separator}
						{index === 1 && start > 1 && (
							<>
								<span
									title={crumbs
										.slice(1, start)
										.map((item) => item.name)
										.join(' / ')}
									{...css({ '--color': colors.textMuted })}
								>
									…
								</span>
								{separator}
							</>
						)}
						<span
							{...css({
								'--min-width': '0',
								'--overflow': 'hidden',
								'--text-overflow': 'ellipsis',
								'--white-space': 'nowrap',
								'--view-transition-name': `folder-crumb-${crumb.id}`,
							})}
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
									{...css({
										'--color': colors.text,
										'--text-decoration': 'underline',
										'--text-underline-offset': '3px',
										'--text-decoration-color': colors.textMuted,
										'--hover_text-decoration-color': 'currentColor',
									})}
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
