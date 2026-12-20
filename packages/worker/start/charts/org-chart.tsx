import { css } from '@tokenami/css'
import { useMemo } from 'react'
import { defineChart, link, rect, text } from '@tanstack/charts'
import { treeLayout } from '@tanstack/charts/hierarchy/tree'
import { decorative } from '@tanstack/charts/mark/decorative'
import { scaleLinear } from '@tanstack/charts/scales/linear'
import { tooltip } from '@tanstack/charts/tooltip'
import { colors } from '#universal/styles/tokens.ts'
import { Chart } from './chart.tsx'
import { tooltipRows } from './tooltip-content.ts'

type Member = { id: string; parentId: string | null; note: string }

export function workbookOrgLayout(members: Array<Member>) {
	if (!members.length) throw new Error('Include at least one group member.')
	const byId = new Map<string, Member>()
	for (const member of members) {
		if (!member.id)
			throw new Error('Enter a name for every organization chart row.')
		if (byId.has(member.id))
			throw new Error('Use a unique name for each member.')
		byId.set(member.id, member)
	}
	for (const { parentId } of members)
		if (parentId !== null && !byId.has(parentId))
			byId.set(parentId, { id: parentId, parentId: null, note: '' })
	let root = '\0'
	while (byId.has(root)) root += '\0'
	try {
		const layout = treeLayout(
			[
				{ id: root, parentId: null, note: '' },
				...Array.from(byId.values(), (member) => ({
					...member,
					parentId: member.parentId ?? root,
				})),
			],
			{
				id: 'id',
				parentId: 'parentId',
				orientation: 'top',
				nodeSize: [180, 88],
			},
		)
		return {
			nodes: layout.nodes.filter(({ id }) => id !== root),
			links: layout.links.filter(({ source }) => source !== root),
		}
	} catch {
		throw new Error('Check for circular reporting relationships.')
	}
}

export function OrganizationChart({
	layout,
	ariaLabel,
	height,
}: {
	layout: ReturnType<typeof workbookOrgLayout>
	ariaLabel: string
	height: number
}) {
	const { definition, width, contentHeight } = useMemo(() => {
		const halfWidth = 74
		const halfHeight = 22
		const xMin = Math.min(...layout.nodes.map(({ x }) => x)) - halfWidth - 12
		const xMax = Math.max(...layout.nodes.map(({ x }) => x)) + halfWidth + 12
		const yMin = Math.min(...layout.nodes.map(({ y }) => y)) - halfHeight - 12
		const yMax = Math.max(...layout.nodes.map(({ y }) => y)) + halfHeight + 12
		const elbows = layout.links.flatMap(({ id, x1, x2, y1, y2 }) => {
			const middle = (y1 + y2) / 2
			return [
				{ id: id + ':top', x1, x2: x1, y1: y1 - halfHeight, y2: middle },
				{ id: id + ':mid', x1, x2, y1: middle, y2: middle },
				{ id: id + ':low', x1: x2, x2, y1: middle, y2: y2 + halfHeight },
			]
		})
		return {
			width: Math.max(280, xMax - xMin),
			contentHeight: Math.max(height, yMax - yMin),
			definition: defineChart({
				marks: [
					decorative(
						link(elbows, {
							x1: 'x1',
							x2: 'x2',
							y1: 'y1',
							y2: 'y2',
							key: 'id',
							stroke: colors.textMuted,
							strokeWidth: 1,
						}),
					),
					rect(layout.nodes, {
						x1: (node) => node.x - halfWidth,
						x2: (node) => node.x + halfWidth,
						y1: (node) => node.y - halfHeight,
						y2: (node) => node.y + halfHeight,
						key: 'id',
						fill: colors.surface,
						stroke: colors.border,
						strokeWidth: 1,
						radius: 7,
					}),
					decorative(
						text(layout.nodes, {
							x: 'x',
							y: 'y',
							key: 'id',
							text: ({ name }) => {
								const letters = Array.from(name)
								return letters.length > 21
									? letters.slice(0, 20).join('') + '…'
									: name
							},
							fill: colors.text,
							fontSize: 12,
							fontWeight: 600,
						}),
					),
				],
				scales: {
					x: { scale: scaleLinear().domain([xMin, xMax]) },
					y: { scale: scaleLinear().domain([yMin, yMax]) },
				},
				guides: false,
				tooltip: {
					use: tooltip,
					content: (points, context) =>
						tooltipRows(points, context, (node) => ({
							label: node.name,
							value: node.data?.note ?? '',
						})),
				},
			}),
		}
	}, [layout, height])
	return (
		<div {...css({ '--overflow': 'auto', '--max-height': `${height}px` })}>
			<div {...css({ '--min-width': `${width}px` })}>
				<Chart
					definition={definition}
					height={contentHeight}
					ariaLabel={ariaLabel}
				/>
			</div>
		</div>
	)
}
