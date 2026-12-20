import { css } from '@tokenami/css'
import { Button } from '../components/button.tsx'
import { spacing } from '#universal/styles/tokens.ts'
import { useId, useMemo, useState } from 'react'
import { scaleLinear } from 'd3-scale'
import { defineChart } from '@tanstack/charts'
import { treemap } from '@tanstack/charts/hierarchy/treemap'
import { tooltip } from '@tanstack/charts/tooltip'
import { chartColor, formatCompactNumber } from '#client/charts/chart-theme.ts'
import { workbookContrastTextColor } from '#universal/workbook-display.ts'
import { Combobox } from '../components/combobox.tsx'
import { renderIcon } from '../components/icon.tsx'
import { Chart } from './chart.tsx'
import { tooltipRows } from './tooltip-content.ts'

type TreemapInput = {
	id: string
	parentId: string | null
	size?: number
	color?: number
}

/** Validate workbook rows and derive sizes and branch IDs for the treemap. */
export function workbookTreemapHierarchy(rows: Array<TreemapInput>) {
	const byId = new Map<string, TreemapInput>()
	const parents = new Set<string>()
	for (const row of rows) {
		if (!row.id) throw new Error('Enter a name for every treemap row.')
		if (byId.has(row.id))
			throw new Error('Use a unique name for each treemap row.')
		byId.set(row.id, row)
		if (row.parentId !== null) parents.add(row.parentId)
	}
	if ([...parents].some((id) => !byId.has(id)))
		throw new Error('Every parent must also appear in the name column.')
	if (rows.filter(({ parentId }) => parentId === null).length !== 1)
		throw new Error('Choose one root row with a blank parent.')
	const branchById = new Map<string, string>()
	function branch(id: string) {
		const path = new Set<string>()
		let current = id
		while (!branchById.has(current)) {
			if (path.has(current))
				throw new Error('A treemap parent cannot be its own descendant.')
			path.add(current)
			const parent = byId.get(current)!.parentId
			if (parent === null || byId.get(parent)!.parentId === null) break
			current = parent
		}
		const result = branchById.get(current) ?? current
		for (const step of path) branchById.set(step, result)
		return result
	}
	let total = 0
	const nodes = rows.map((row) => {
		const value = parents.has(row.id) ? 0 : row.size
		if (value === undefined || !Number.isFinite(value) || value < 0)
			throw new Error('Each leaf needs a nonnegative size.')
		total += value
		return { ...row, value, branch: branch(row.id) }
	})
	if (!Number.isFinite(total) || total <= 0)
		throw new Error('Include a positive leaf size and a finite total.')
	return nodes
}

/** Drill into a workbook hierarchy. See Workbook charts in docs/contributing/ui-components.md. */
export function TreemapChart({
	nodes,
	height,
	ariaLabel,
}: {
	nodes: ReturnType<typeof workbookTreemapHierarchy>
	height: number
	ariaLabel: string
}) {
	const [drilled, setDrilled] = useState<string>()
	const branchPicker = useId()
	const navigation = useMemo(() => {
		const byId = new Map(nodes.map((node) => [node.id, node]))
		const children = new Map<string, Array<string>>()
		for (const { id, parentId } of nodes) {
			if (parentId === null) continue
			const siblings = children.get(parentId) ?? []
			siblings.push(id)
			children.set(parentId, siblings)
		}
		const positive = new Set<string>()
		for (const { id, value } of nodes) {
			if (value <= 0) continue
			let ancestor: string | null = id
			while (ancestor !== null && !positive.has(ancestor)) {
				positive.add(ancestor)
				ancestor = byId.get(ancestor)!.parentId
			}
		}
		const root = nodes.find(({ parentId }) => parentId === null)!
		const current =
			drilled && children.has(drilled) && positive.has(drilled)
				? byId.get(drilled)!
				: root
		const path = [current.id]
		let parent = current.parentId
		while (parent !== null) {
			path.unshift(parent)
			parent = byId.get(parent)!.parentId
		}
		const nextBranch = new Map<string, string>()
		const visible: typeof nodes = [{ ...current, parentId: null }]
		const branches: Array<string> = []
		for (const child of children.get(current.id) ?? []) {
			const descendants = [child]
			for (let index = 0; index < descendants.length; index++) {
				const id = descendants[index]!
				visible.push(byId.get(id)!)
				descendants.push(...(children.get(id) ?? []))
			}
			if (positive.has(child) && children.has(child)) {
				branches.push(child)
				for (const id of descendants) nextBranch.set(id, child)
			}
		}
		return { path, branches, visible, nextBranch }
	}, [nodes, drilled])
	const definition = useMemo(() => {
		const palette = Object.values(chartColor)
		const branches = [
			...new Set(
				nodes.filter(({ value }) => value > 0).map(({ branch }) => branch),
			),
		]
		const colors = new Map(
			branches.map((branch, index) => [
				branch,
				palette[index % palette.length]!,
			]),
		)
		const numericColors = nodes.flatMap(({ color, value }) =>
			value > 0 && color !== undefined && Number.isFinite(color) ? [color] : [],
		)
		const min = Math.min(...numericColors)
		const max = Math.max(...numericColors)
		const scale = scaleLinear<string>()
			.domain([min, max])
			.range(['#cce4ff', '#103e87'])
			.clamp(true)
		const fill = (node: (typeof nodes)[number] | null) =>
			node?.color !== undefined && Number.isFinite(max - min)
				? scale(node.color)
				: (colors.get(node?.branch ?? '') ?? chartColor.blue)
		return defineChart({
			marks: [
				treemap(navigation.visible, {
					nodeId: 'id',
					parentId: 'parentId',
					value: 'value',
					paddingInner: 2,
					paddingOuter: 2,
					fill: (node) => fill(node.data),
					label: 'name',
					labelFill: (node) =>
						node.data?.color !== undefined && Number.isFinite(max - min)
							? node.data.color > min + (max - min) * 0.48
								? '#ffffff'
								: '#141b25'
							: workbookContrastTextColor(fill(node.data)),
					labelFontWeight: 600,
				}),
			],
			scales: { x: null, y: null },
			guides: false,
			tooltip: {
				use: tooltip,
				content: (points, context) =>
					tooltipRows(
						points,
						context,
						(node) => ({
							label: node.name,
							value: formatCompactNumber(node.value),
						}),
						points[0]?.datum.parentId ?? undefined,
					),
			},
		})
	}, [nodes, navigation.visible])
	const hasNavigation =
		navigation.path.length > 1 || navigation.branches.length > 0
	return (
		<div>
			{hasNavigation && (
				<div
					{...css({
						'--display': 'flex',
						'--flex-wrap': 'wrap',
						'--align-items': 'center',
						'--gap': `calc(${spacing.xs} * 6 / 4)`,
					})}
				>
					<nav
						aria-label="Treemap path"
						{...css({
							'--display': 'flex',
							'--flex-wrap': 'wrap',
							'--align-items': 'center',
							'--gap': spacing.xs,
							'--font-size': '0.8125rem',
						})}
					>
						{navigation.path.map((id, index) => (
							<span
								key={id}
								{...css({
									'--display': 'inline-flex',
									'--align-items': 'center',
									'--gap': spacing.xs,
								})}
							>
								{index > 0 && renderIcon('chevron-right', { size: '12px' })}
								{index === navigation.path.length - 1 ? (
									<span aria-current="location">{id}</span>
								) : (
									<Button
										type="button"
										variant="ghost"
										size="sm"
										onClick={() => setDrilled(id)}
									>
										{id}
									</Button>
								)}
							</span>
						))}
					</nav>
					{navigation.branches.length > 0 && (
						<Combobox
							id={branchPicker}
							label="Treemap branch"
							hideLabel
							selectOnly
							compact
							placeholder="Open branch"
							value=""
							options={navigation.branches.map((id) => ({ id, label: id }))}
							onChange={setDrilled}
						/>
					)}
				</div>
			)}
			<Chart
				definition={definition}
				height={hasNavigation ? Math.max(100, height - 40) : height}
				ariaLabel={ariaLabel}
				ariaDescription={
					navigation.branches.length
						? 'Select a tile to open its branch.'
						: undefined
				}
				onSelect={(point) => {
					const branch = point && navigation.nextBranch.get(point.datum.id)
					if (branch) setDrilled(branch)
				}}
			/>
		</div>
	)
}
