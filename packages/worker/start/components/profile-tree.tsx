/** @jsxImportSource @emotion/react */
import type { CSSObject } from '@emotion/react'
import { type KeyboardEvent, type ReactNode, useRef, useState } from 'react'
import {
	type ProfileHierarchyItem,
	type ProfileTreeNode,
	ancestorIds,
	findTreeNode,
	visibleTreeIds,
} from '#universal/profiles.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'

export function ProfileTree<Profile extends ProfileHierarchyItem>(props: {
	tree: ReadonlyArray<ProfileTreeNode<Profile>>
	selectedId: string | null
	onSelect: (id: string) => void
	collapsed: ReadonlySet<string>
	onCollapsedChange: (collapsed: ReadonlySet<string>) => void
	/** Accessible name of a row. */
	itemLabel: (node: ProfileTreeNode<Profile>) => string
	/** Badges and meta after the name. */
	renderDetails?: (node: ProfileTreeNode<Profile>) => ReactNode
	/** Draw a radio mark on each row, for trees that pick a form value. */
	selectionMark?: boolean
	'aria-label'?: string
	'aria-labelledby'?: string
	'data-testid'?: string
}) {
	const { tree, collapsed, selectedId } = props
	const [focusedId, setFocusedId] = useState<string | null>(selectedId)
	const refs = useRef(new Map<string, HTMLLIElement>())
	const visible = visibleTreeIds(tree, collapsed)
	const activeId =
		[focusedId, selectedId].find((id) => id && visible.includes(id)) ??
		visible[0] ??
		null
	const selectedPath = new Set(selectedId ? ancestorIds(tree, selectedId) : [])
	const selectedName = selectedId
		? findTreeNode(tree, selectedId)?.profile.name
		: undefined

	function focus(id: string | null | undefined) {
		if (!id) return
		setFocusedId(id)
		const item = refs.current.get(id)
		// The item holds its whole branch, so scroll to its own row instead.
		item?.focus({ preventScroll: true })
		item?.firstElementChild?.scrollIntoView({ block: 'nearest' })
	}
	function setOpen(id: string, open: boolean) {
		const next = new Set(collapsed)
		if (open) next.delete(id)
		else next.add(id)
		props.onCollapsedChange(next)
	}
	function onKeyDown(event: KeyboardEvent<HTMLUListElement>) {
		if (!activeId || event.altKey || event.ctrlKey || event.metaKey) return
		const index = visible.indexOf(activeId)
		const node = findTreeNode(tree, activeId)
		const hasChildren = Boolean(node?.children.length)
		const open = hasChildren && !collapsed.has(activeId)
		switch (event.key) {
			case 'ArrowDown':
				focus(visible[index + 1])
				break
			case 'ArrowUp':
				focus(visible[index - 1])
				break
			case 'Home':
				focus(visible[0])
				break
			case 'End':
				focus(visible.at(-1))
				break
			case 'ArrowRight':
				if (hasChildren && !open) setOpen(activeId, true)
				else if (open) focus(node?.children[0]?.profile.id)
				break
			case 'ArrowLeft':
				if (open) setOpen(activeId, false)
				else focus(ancestorIds(tree, activeId).at(-1))
				break
			case 'Enter':
			case ' ':
				props.onSelect(activeId)
				break
			default:
				return
		}
		event.preventDefault()
	}

	function renderNodes(nodes: ReadonlyArray<ProfileTreeNode<Profile>>) {
		return nodes.map((node) => {
			const { id, name, status = 'active' } = node.profile
			const hasChildren = node.children.length > 0
			const open = hasChildren && !collapsed.has(id)
			const selected = selectedId === id
			const hidesSelected = hasChildren && !open && selectedPath.has(id)
			return (
				<li
					key={id}
					ref={(element) => {
						if (element) refs.current.set(id, element)
						else refs.current.delete(id)
					}}
					role="treeitem"
					aria-level={node.level}
					aria-selected={selected}
					aria-expanded={hasChildren ? open : undefined}
					aria-label={`${props.itemLabel(node)}${hidesSelected ? `, contains selected ${selectedName}` : ''}`}
					tabIndex={activeId === id ? 0 : -1}
					data-profile-id={id}
					data-profile-status={status}
					onFocus={(event) => {
						if (event.target === event.currentTarget) setFocusedId(id)
					}}
					onClick={(event) => {
						event.stopPropagation()
						setFocusedId(id)
						props.onSelect(id)
					}}
					css={treeItemCss}
				>
					<div
						css={rowCss(selected, status !== 'active')}
						data-parent-inactive={status === 'parent_inactive' ? '' : undefined}
					>
						{hasChildren ? (
							<span
								aria-hidden="true"
								data-profile-toggle=""
								css={toggleCss}
								onClick={(event) => {
									event.stopPropagation()
									setFocusedId(id)
									setOpen(id, !open)
								}}
							>
								{open ? '▾' : '▸'}
							</span>
						) : (
							<span aria-hidden="true" css={toggleCss}>
								{props.selectionMark ? null : '•'}
							</span>
						)}
						{props.selectionMark ? (
							<span
								aria-hidden="true"
								data-mark={
									selected ? 'selected' : hidesSelected ? 'inside' : undefined
								}
								css={markCss}
							/>
						) : null}
						<span css={contentCss}>
							<span
								css={{
									fontWeight: typography.fontWeight.semibold,
									textDecoration:
										status === 'revoked' ? 'line-through' : 'none',
									minWidth: 0,
									overflowWrap: 'anywhere',
								}}
							>
								{name}
							</span>
							{props.renderDetails?.(node)}
						</span>
					</div>
					{open ? (
						<ul role="group" css={groupCss}>
							{renderNodes(node.children)}
						</ul>
					) : null}
				</li>
			)
		})
	}

	return (
		<ul
			role="tree"
			aria-label={props['aria-label']}
			aria-labelledby={props['aria-labelledby']}
			data-testid={props['data-testid']}
			onKeyDown={onKeyDown}
			css={treeCss}
		>
			{renderNodes(tree)}
		</ul>
	)
}

const treeCss: CSSObject = {
	listStyle: 'none',
	margin: 0,
	padding: 0,
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr)',
	gap: spacing.xs,
}

const groupCss: CSSObject = {
	...treeCss,
	margin: `${spacing.xs} 0 0 ${spacing.md}`,
	padding: `0 0 0 ${spacing.md}`,
	borderInlineStart: `1px solid ${colors.border}`,
	'@media (max-width: 30rem)': {
		marginInlineStart: spacing.sm,
		paddingInlineStart: spacing.sm,
	},
}

const treeItemCss: CSSObject = {
	position: 'relative',
	outline: 'none',
	'ul[role="group"] > &::before': {
		content: '""',
		position: 'absolute',
		insetInlineStart: `calc(-1 * ${spacing.md})`,
		top: '1.05rem',
		width: spacing.md,
		borderTop: `1px solid ${colors.border}`,
		'@media (max-width: 30rem)': {
			insetInlineStart: `calc(-1 * ${spacing.sm})`,
			width: spacing.sm,
		},
	},
	'&:focus-visible > div': {
		outline: `2px solid ${colors.primary}`,
		outlineOffset: -2,
	},
}

function rowCss(selected: boolean, inactive: boolean): CSSObject {
	return {
		display: 'flex',
		alignItems: 'center',
		gap: spacing.sm,
		minHeight: '2.1rem',
		padding: `${spacing.xs} ${spacing.sm}`,
		borderRadius: radius.md,
		cursor: 'pointer',
		// Clear the sticky site header when keyboard focus scrolls here.
		scrollMarginTop: '5.5rem',
		border: `1px solid ${selected ? colors.primary : 'transparent'}`,
		backgroundColor: selected ? colors.primarySoftest : 'transparent',
		opacity: inactive ? 0.72 : 1,
		'&[data-parent-inactive]': {
			borderStyle: 'dashed',
			borderColor: selected ? colors.primary : colors.border,
		},
		':hover': { backgroundColor: colors.primarySoftest },
	}
}

const contentCss: CSSObject = {
	flex: 1,
	minWidth: 0,
	display: 'flex',
	flexWrap: 'wrap',
	alignItems: 'center',
	columnGap: spacing.sm,
}

const toggleCss: CSSObject = {
	width: '1.5rem',
	height: '1.5rem',
	flexShrink: 0,
	display: 'grid',
	placeItems: 'center',
	color: colors.textMuted,
}

const markCss: CSSObject = {
	boxSizing: 'border-box',
	width: '1rem',
	height: '1rem',
	flexShrink: 0,
	display: 'grid',
	placeItems: 'center',
	border: `1px solid ${colors.textMuted}`,
	borderRadius: radius.full,
	'&[data-mark="selected"]': { border: `5px solid ${colors.primary}` },
	'&[data-mark="inside"]': {
		borderColor: colors.primary,
		'&::after': {
			content: '""',
			width: '0.5rem',
			borderTop: `2px solid ${colors.primary}`,
		},
	},
}
