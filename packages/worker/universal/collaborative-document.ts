import type { PageSuggestionAnchor } from './file-collaboration.ts'
import * as Y from 'yjs'
import {
	readWorkspacePresentation,
	patchWorkspacePresentation,
	type PresentationSlideOperation,
	presentationNoteCues,
	presentationRevealIds,
	replacePresentationNoteCue,
	maxPresentationNotesLength,
	workspacePresentationMediaType,
	workspacePresentationSchema,
} from './workspace-presentation.ts'
import {
	readWorkspaceWorkbook,
	applyWorkbookCellUpdate,
	workspaceWorkbookMediaType,
	workspaceWorkbookSchema,
	type WorkspaceWorkbook,
	type WorkbookCellUpdate,
	type WorkbookChart,
	compareWorkbookConditionalRules,
	type WorkbookConditionalFormat,
	type WorkbookConditionalRulePlacement,
	type WorkbookDropdown,
	type WorkbookPivot,
	type WorkbookFilterView,
	setWorkbookFilterView,
	setWorkbookLineVisibility,
	type WorkbookLineVisibility,
	type WorkbookLineGroupChange,
	type WorkbookLineGroup,
	setWorkbookLineGroup,
	type WorkbookMerge,
	type WorkbookMergeChange,
	setWorkbookMerges,
	assertWorkbookMergeUpdates,
	setWorkbookConditionalFormatRule,
	placeWorkbookConditionalRule,
	setWorkbookDropdownRule,
	assertWorkbookDropdownValues,
	type WorkbookNamedRange,
	resolveWorkbookNamedRange,
	workbookRangeNameSchema,
	renameWorkbookSheet,
	appendWorkbookLines,
	workbookSheetMoveIndexes,
	setWorkbookSheetHidden,
	setWorkbookSheetTabColor,
	setWorkbookChart,
	setWorkbookNamedRange,
	setWorkbookPivot,
	resizeWorkbookColumn,
	resizeWorkbookRow,
	type WorkbookRowResize,
	type WorkbookColumnResize,
	type WorkbookSheetMove,
} from './workspace-workbook.ts'
import {
	Fragment,
	Schema,
	type Node as ProseMirrorNode,
} from '@tiptap/pm/model'
import { Transform } from '@tiptap/pm/transform'
import {
	applyWorkbookDataImport,
	prepareWorkbookCellWrites,
	type WorkbookDataImport,
} from './workbook-csv.ts'
import {
	loadWorkbookFormulaOffsetter,
	loadWorkbookRangeMoveReferenceRewriter,
	loadWorkbookSheetReferenceRewriter,
} from '#universal/workbook-sheet-references.ts'
import {
	absolutePositionToRelativePosition,
	initProseMirrorDoc,
	prosemirrorJSONToYDoc,
	prosemirrorToYDoc,
	relativePositionToAbsolutePosition,
	yDocToProsemirrorJSON,
	updateYFragment,
} from 'y-prosemirror'
import {
	readWorkspacePage,
	writeWorkspacePage,
	workspacePageMediaType,
	pageTextStyles,
} from './workspace-page.ts'

import {
	pageBlocksToDocument,
	pageDocumentToBlocks,
	pageDocumentInStorageOrder,
	pageTableNodes,
	workspaceContentsNode,
	workspaceTableNodes,
	workspaceTextAttributes,
	mapPageBlockPosition,
	projectPageBlockOrder,
} from './workspace-page-document.ts'

const schema = new Schema({
	marks: {
		...Object.fromEntries(
			pageTextStyles.map((style) => [
				style,
				style === 'code' ? { excludes: '_' } : {},
			]),
		),
		link: { attrs: { href: {}, target: { default: null } }, inclusive: false },
	},
	nodes: {
		...pageTableNodes,
		doc: { content: 'block*' },
		text: { group: 'inline' },
		hardBreak: { inline: true, group: 'inline' },
		workspaceText: {
			group: 'block',
			content: 'inline*',
			attrs: workspaceTextAttributes,
		},
		...workspaceTableNodes,
		workspaceContents: workspaceContentsNode,
		workspaceFile: {
			group: 'block',
			atom: true,
			attrs: {
				id: { default: null },
				fileId: { default: null },
				workbookRange: { default: null },
				workbookFilterView: { default: null },
				sourceBlockId: { default: null },
			},
		},
	},
})
/** Turn offsets in the current Page revision into Yjs positions for review. */
export function createPageSuggestionAnchor(
	doc: Y.Doc,
	range: { blockId: string; from: number; to: number; revisionId: string },
): PageSuggestionAnchor {
	const fragment = doc.getXmlFragment('default')
	const { doc: page, mapping } = initProseMirrorDoc(fragment, schema)
	const ranks = doc.getMap<number>('page-block-ranks')
	const ordered = ranks.size ? projectPageBlockOrder(page, ranks) : page
	let start: number | undefined
	ordered.forEach((node, position) => {
		if (
			node.type.name === 'workspaceText' &&
			node.attrs.id === range.blockId &&
			Number.isInteger(range.from) &&
			Number.isInteger(range.to) &&
			range.from >= 0 &&
			range.from < range.to &&
			range.to <= node.content.size
		)
			start = position + 1
	})
	if (start === undefined) throw new Error('Select text in one Page block.')
	const from = mapPageBlockPosition(ordered, page, start + range.from)
	const to = mapPageBlockPosition(ordered, page, start + range.to)
	if (from === null || to === null)
		throw new Error('Select text in one Page block.')
	const quote = ordered.textBetween(
		start + range.from,
		start + range.to,
		'\n',
		'\n',
	)
	if (!quote || quote.length > 2000)
		throw new Error('Select up to 2,000 characters for a suggested edit.')
	const end = absolutePositionToRelativePosition(to, fragment, mapping)
	const endPosition = Y.createAbsolutePositionFromRelativePosition(end, doc)
	return {
		kind: 'text',
		blockId: range.blockId,
		start: JSON.stringify(
			absolutePositionToRelativePosition(from, fragment, mapping),
		),
		// Keep the end attached to the last selected character when someone
		// types at the boundary after the quote.
		end: JSON.stringify(
			endPosition
				? Y.createRelativePositionFromTypeIndex(
						endPosition.type,
						endPosition.index,
						-1,
					)
				: end,
		),
		quote,
		revisionId: range.revisionId,
	}
}

/** Apply a suggested replacement only while its original text still matches. */
export function applyCollaborativePageSuggestion(
	doc: Y.Doc,
	anchor: PageSuggestionAnchor,
	replacement: string,
) {
	const fragment = doc.getXmlFragment('default')
	const { doc: page, meta, mapping } = initProseMirrorDoc(fragment, schema)
	function resolve(encoded: string) {
		try {
			return relativePositionToAbsolutePosition(
				doc,
				fragment,
				Y.createRelativePositionFromJSON(JSON.parse(encoded)),
				mapping,
			)
		} catch {
			return null
		}
	}
	const from = resolve(anchor.start)
	const to = resolve(anchor.end)
	if (
		from === null ||
		to === null ||
		from >= to ||
		page.textBetween(from, to, '\n', '\n') !== anchor.quote
	)
		throw new Error(
			'The suggested text changed. Review the current text before proposing a new edit.',
		)
	const start = page.resolve(from)
	const end = page.resolve(to)
	if (
		!start.sameParent(end) ||
		start.parent.type.name !== 'workspaceText' ||
		start.parent.attrs.id !== anchor.blockId
	)
		throw new Error('The suggested block is no longer available.')
	if (replacement === anchor.quote) return
	const marks = start.marksAcross(end) ?? start.marks()
	const inline = replacement
		.split(/\r?\n/)
		.flatMap((text, index) => [
			...(index ? [schema.nodes.hardBreak!.create()] : []),
			...(text ? [schema.text(text, marks)] : []),
		])
	const updated = new Transform(page).replaceWith(
		from,
		to,
		Fragment.fromArray(inline),
	).doc
	updateYFragment(doc, fragment, updated, meta)
}

type WorkbookSheet = WorkspaceWorkbook['sheets'][number]
type SheetStructure = Omit<
	WorkbookSheet,
	| 'cells'
	| 'hidden'
	| 'hideGridlines'
	| 'tabColor'
	| 'columnWidths'
	| 'rowHeights'
	| 'frozenRow'
	| 'frozenColumn'
	| 'charts'
	| 'conditionalFormats'
	| 'dropdowns'
	| 'pivots'
>

type WorkbookAxis = 'rows' | 'columns'

function workbookAxisTail(doc: Y.Doc, sheetId: string, axis: WorkbookAxis) {
	return doc.getArray<string>(`workbook-${axis}:${sheetId}`)
}

function readWorkbookAxis(
	doc: Y.Doc,
	sheet: SheetStructure,
	axis: WorkbookAxis,
) {
	return [
		...new Set([
			...sheet[axis],
			...workbookAxisTail(doc, sheet.id, axis).toArray(),
		]),
	]
}

function replaceWorkbook(doc: Y.Doc, workbook: WorkspaceWorkbook) {
	const sheets = doc.getMap<SheetStructure>('workbook-sheets')
	const cells = doc.getMap<WorkbookSheet['cells'][string]>('workbook-cells')
	const order = workbook.sheets.map((sheet) => sheet.id)
	const sheetIds = new Set(order)
	const cellIds = new Set<string>()
	const columnWidths = doc.getMap<number>('workbook-column-widths')
	const widthKeys = new Set<string>()
	const rowHeights = doc.getMap<number>('workbook-row-heights')
	const heightKeys = new Set<string>()
	const hiddenSheets = doc.getMap<true>('workbook-hidden-sheets')
	const hiddenGridlines = doc.getMap<true>('workbook-hidden-gridlines')
	const tabColors = doc.getMap<string>('workbook-tab-colors')
	const frozen = doc.getMap<true | number>('workbook-frozen')
	const chartMap = doc.getMap<WorkbookChart>('workbook-charts')
	const chartIds = new Set<string>()
	const conditionalFormats = doc.getMap<WorkbookConditionalFormat>(
		'workbook-conditional-formats',
	)
	const conditionIds = new Set<string>()
	const dropdownMap = doc.getMap<WorkbookDropdown>('workbook-dropdowns')
	const dropdownIds = new Set<string>()
	const pivotMap = doc.getMap<WorkbookPivot>('workbook-pivots')
	const pivotIds = new Set<string>()
	const filterViewMap = doc.getMap<WorkbookFilterView>('workbook-filter-views')
	const filterViewIds = new Set<string>()
	const hiddenLines = doc.getMap<true>('workbook-hidden-lines')
	const hiddenLineKeys = new Set<string>()
	const groupMap = doc.getMap<WorkbookLineGroup>('workbook-line-groups')
	const groupKeys = new Set<string>()
	const mergeMap = doc.getMap<WorkbookMerge>('workbook-merges')
	const mergeKeys = new Set<string>()
	doc.transact(() => {
		const namedRanges = doc.getMap<WorkbookNamedRange>('workbook-named-ranges')
		const nextRanges = new Map(
			(workbook.namedRanges ?? []).map((range) => [
				range.name.toLowerCase(),
				range,
			]),
		)
		for (const key of namedRanges.keys())
			if (!nextRanges.has(key)) namedRanges.delete(key)
		for (const [key, range] of nextRanges) {
			if (JSON.stringify(namedRanges.get(key)) !== JSON.stringify(range))
				namedRanges.set(key, range)
		}
		const sheetOrder = doc.getArray<string>('workbook-order')
		const previous = sheetOrder.toArray()
		const existingIds = new Set(previous)
		const retained = order.filter((id) => existingIds.has(id))
		if (
			retained.length === previous.length &&
			retained.every((id, index) => previous[index] === id)
		) {
			// Keep existing Yjs entries in place so inserting a sheet does not
			// replace or compete with a peer's edits to the rest of the order.
			let index = 0
			while (index < order.length) {
				if (existingIds.has(order[index]!)) {
					index++
					continue
				}
				const start = index
				while (index < order.length && !existingIds.has(order[index]!)) index++
				sheetOrder.insert(start, order.slice(start, index))
			}
		} else {
			sheetOrder.delete(0, sheetOrder.length)
			sheetOrder.push(order)
		}
		for (const id of sheets.keys()) {
			if (sheetIds.has(id)) continue
			sheets.delete(id)
			for (const axis of ['rows', 'columns'] as const) {
				const tail = workbookAxisTail(doc, id, axis)
				if (tail.length) tail.delete(0, tail.length)
			}
		}
		for (const key of frozen.keys()) {
			if (!sheetIds.has(key.split(':')[0]!)) frozen.delete(key)
		}
		for (const id of tabColors.keys()) {
			if (!sheetIds.has(id)) tabColors.delete(id)
		}
		for (const id of hiddenSheets.keys()) {
			if (!sheetIds.has(id)) hiddenSheets.delete(id)
		}
		for (const id of hiddenGridlines.keys()) {
			if (!sheetIds.has(id)) hiddenGridlines.delete(id)
		}
		for (const {
			cells: contents,
			columnWidths: widths,
			rowHeights: heights,
			hidden,
			hideGridlines,
			tabColor,
			frozenRow,
			frozenColumn,
			charts,
			conditionalFormats: conditions,
			dropdowns,
			pivots,
			filterViews,
			hiddenRows,
			hiddenColumns,
			lineGroups,
			merges,
			...structure
		} of workbook.sheets) {
			const currentSheet = sheets.get(structure.id)
			for (const axis of ['rows', 'columns'] as const) {
				if (!currentSheet) break
				const tail = workbookAxisTail(doc, structure.id, axis)
				const previous = readWorkbookAxis(doc, currentSheet, axis)
				if (
					previous.length <= structure[axis].length &&
					previous.every((id, index) => structure[axis][index] === id)
				) {
					const added = structure[axis].slice(previous.length)
					if (added.length) tail.push(added)
					structure[axis] = currentSheet[axis]
				} else if (tail.length) tail.delete(0, tail.length)
			}
			if (JSON.stringify(currentSheet) !== JSON.stringify(structure))
				sheets.set(structure.id, structure)
			for (const [column, width] of Object.entries(widths ?? {})) {
				const key = structure.id + ':' + column
				widthKeys.add(key)
				if (columnWidths.get(key) !== width) columnWidths.set(key, width)
			}
			for (const [row, height] of Object.entries(heights ?? {})) {
				const key = structure.id + ':' + row
				heightKeys.add(key)
				if (rowHeights.get(key) !== height) rowHeights.set(key, height)
			}
			if (tabColor && tabColors.get(structure.id) !== tabColor)
				tabColors.set(structure.id, tabColor)
			if (!tabColor && tabColors.has(structure.id))
				tabColors.delete(structure.id)
			if (hidden && !hiddenSheets.has(structure.id))
				hiddenSheets.set(structure.id, true)
			if (!hidden && hiddenSheets.has(structure.id))
				hiddenSheets.delete(structure.id)
			if (hideGridlines && !hiddenGridlines.has(structure.id))
				hiddenGridlines.set(structure.id, true)
			if (!hideGridlines && hiddenGridlines.has(structure.id))
				hiddenGridlines.delete(structure.id)
			setCollaborativeWorkbookFreeze(
				doc,
				structure.id,
				'row',
				frozenRow ?? false,
			)
			setCollaborativeWorkbookFreeze(
				doc,
				structure.id,
				'column',
				frozenColumn ?? false,
			)
			for (const chart of charts ?? []) {
				const key = structure.id + ':' + chart.id
				chartIds.add(key)
				if (JSON.stringify(chartMap.get(key)) !== JSON.stringify(chart))
					chartMap.set(key, chart)
			}
			for (const condition of conditions ?? []) {
				const key = structure.id + ':' + condition.id
				conditionIds.add(key)
				if (
					JSON.stringify(conditionalFormats.get(key)) !==
					JSON.stringify(condition)
				)
					conditionalFormats.set(key, condition)
			}
			for (const dropdown of dropdowns ?? []) {
				const key = structure.id + ':' + dropdown.id
				dropdownIds.add(key)
				if (JSON.stringify(dropdownMap.get(key)) !== JSON.stringify(dropdown))
					dropdownMap.set(key, dropdown)
			}
			for (const pivot of pivots ?? []) {
				const key = structure.id + ':' + pivot.id
				pivotIds.add(key)
				if (JSON.stringify(pivotMap.get(key)) !== JSON.stringify(pivot))
					pivotMap.set(key, pivot)
			}
			for (const [axis, ids] of [
				['row', hiddenRows],
				['column', hiddenColumns],
			] as const) {
				for (const id of ids ?? []) {
					const key = structure.id + ':' + axis + ':' + id
					hiddenLineKeys.add(key)
					if (!hiddenLines.has(key)) hiddenLines.set(key, true)
				}
			}
			for (const merge of merges ?? []) {
				const key = structure.id + ':' + merge.id
				mergeKeys.add(key)
				if (JSON.stringify(mergeMap.get(key)) !== JSON.stringify(merge))
					mergeMap.set(key, merge)
			}
			for (const group of lineGroups ?? []) {
				const key = structure.id + ':' + group.id
				groupKeys.add(key)
				if (JSON.stringify(groupMap.get(key)) !== JSON.stringify(group))
					groupMap.set(key, group)
			}
			for (const view of filterViews ?? []) {
				const key = structure.id + ':' + view.id
				filterViewIds.add(key)
				if (JSON.stringify(filterViewMap.get(key)) !== JSON.stringify(view))
					filterViewMap.set(key, view)
			}
			for (const [key, cell] of Object.entries(contents)) {
				const id = structure.id + ':' + key
				cellIds.add(id)
				const current = cells.get(id)
				if (
					current?.input !== cell.input ||
					current.format !== cell.format ||
					current.numberFormatCode !== cell.numberFormatCode ||
					current.alignment !== cell.alignment ||
					current.verticalAlignment !== cell.verticalAlignment ||
					current.fontSize !== cell.fontSize ||
					current.fontFamily !== cell.fontFamily ||
					current.wrap !== cell.wrap ||
					current.overflow !== cell.overflow ||
					current.rotation !== cell.rotation ||
					current.textColor !== cell.textColor ||
					current.fillColor !== cell.fillColor ||
					current.borders?.join() !== cell.borders?.join() ||
					current.note !== cell.note ||
					current.link !== cell.link ||
					current.bold !== cell.bold ||
					current.italic !== cell.italic ||
					current.underline !== cell.underline ||
					current.strikethrough !== cell.strikethrough ||
					current.checkbox !== cell.checkbox
				)
					cells.set(id, cell)
			}
		}
		for (const key of columnWidths.keys())
			if (!widthKeys.has(key)) columnWidths.delete(key)
		for (const key of rowHeights.keys())
			if (!heightKeys.has(key)) rowHeights.delete(key)
		for (const key of chartMap.keys()) {
			if (!chartIds.has(key)) chartMap.delete(key)
		}
		for (const key of conditionalFormats.keys()) {
			if (!conditionIds.has(key)) conditionalFormats.delete(key)
		}
		for (const key of dropdownMap.keys()) {
			if (!dropdownIds.has(key)) dropdownMap.delete(key)
		}
		for (const key of pivotMap.keys()) {
			if (!pivotIds.has(key)) pivotMap.delete(key)
		}
		for (const key of mergeMap.keys())
			if (!mergeKeys.has(key)) mergeMap.delete(key)
		for (const key of groupMap.keys())
			if (!groupKeys.has(key)) groupMap.delete(key)
		for (const key of hiddenLines.keys()) {
			if (!hiddenLineKeys.has(key)) hiddenLines.delete(key)
		}
		for (const key of filterViewMap.keys()) {
			if (!filterViewIds.has(key)) filterViewMap.delete(key)
		}
		for (const id of cells.keys()) {
			if (!cellIds.has(id)) cells.delete(id)
		}
	})
}

const workbookEditOrigin = Symbol('workbook-edit')
export const workbookRevisionOrigin = Symbol('workbook-revision')

export function createWorkbookUndoManager(doc: Y.Doc) {
	// Appended rows and columns live in separate arrays created as sheets are added.
	return new Y.UndoManager(doc, {
		trackedOrigins: new Set([workbookEditOrigin, workbookRevisionOrigin]),
		captureTimeout: 0,
		captureTransaction: (transaction) =>
			transaction.changedParentTypes.size > 0,
	})
}

export function updateCollaborativeWorkbookCells(
	doc: Y.Doc,
	sheetId: string,
	updates: Array<WorkbookCellUpdate>,
) {
	updateCollaborativeWorkbookCellBatches(doc, [{ sheetId, updates }])
}

export type WorkbookCellBatch = {
	sheetId: string
	updates: Array<WorkbookCellUpdate>
}

export function updateCollaborativeWorkbookCellBatches(
	doc: Y.Doc,
	batches: Array<WorkbookCellBatch>,
) {
	const hasDropdowns = doc.getMap('workbook-dropdowns').size > 0
	const hasMerges = doc.getMap('workbook-merges').size > 0
	const workbook =
		hasDropdowns || hasMerges ? readCollaborativeWorkbook(doc) : undefined
	for (const { sheetId, updates } of batches) {
		const sheet = workbook?.sheets.find((candidate) => candidate.id === sheetId)
		if (!sheet) continue
		if (
			hasMerges &&
			updates.some(
				({ input, note, link, checkbox }) => input || note || link || checkbox,
			)
		)
			assertWorkbookMergeUpdates(sheet, updates)
	}
	if (hasDropdowns && workbook) {
		const changedInputs = new Map<WorkbookSheet, Set<string>>()
		for (const { sheetId, updates } of batches) {
			const sheet = workbook.sheets.find(
				(candidate) => candidate.id === sheetId,
			)
			if (!sheet) continue
			const keys = changedInputs.get(sheet) ?? new Set<string>()
			for (const update of updates) {
				if (update.input === undefined) continue
				const next = applyWorkbookCellUpdate(sheet.cells[update.key], update)
				if (next) sheet.cells[update.key] = next
				else delete sheet.cells[update.key]
				keys.add(update.key)
			}
			changedInputs.set(sheet, keys)
		}
		for (const [sheet, keys] of changedInputs)
			assertWorkbookDropdownValues(
				workbook,
				sheet,
				[...keys].map((key) => ({
					key,
					input: sheet.cells[key]?.input,
				})),
			)
	}
	doc.transact(() => {
		for (const { sheetId, updates } of batches)
			for (const update of updates)
				updateCollaborativeWorkbookCell(doc, sheetId, update)
	}, workbookEditOrigin)
}

function updateCollaborativeWorkbookCell(
	doc: Y.Doc,
	sheetId: string,
	update: WorkbookCellUpdate,
) {
	const { key } = update
	const sheet = doc.getMap<SheetStructure>('workbook-sheets').get(sheetId)
	const [row, column, extra] = key.split(':')
	if (
		!sheet ||
		!row ||
		!column ||
		extra !== undefined ||
		(!sheet.rows.includes(row) &&
			!workbookAxisTail(doc, sheetId, 'rows').toArray().includes(row)) ||
		(!sheet.columns.includes(column) &&
			!workbookAxisTail(doc, sheetId, 'columns').toArray().includes(column))
	)
		return
	const cells = doc.getMap<WorkbookSheet['cells'][string]>('workbook-cells')
	const id = sheetId + ':' + key
	const previous = cells.get(id)
	const next = applyWorkbookCellUpdate(previous, update)
	if (next === previous) return
	if (next) cells.set(id, next)
	else cells.delete(id)
}

export function addCollaborativeWorkbookSheets(
	doc: Y.Doc,
	sheets: Array<WorkbookSheet>,
	namedRanges: Array<WorkbookNamedRange> = [],
	afterSheetId?: string,
) {
	const workbook = readCollaborativeWorkbook(doc)
	const index =
		afterSheetId === undefined
			? workbook.sheets.length - 1
			: workbook.sheets.findIndex((sheet) => sheet.id === afterSheetId)
	if (index < 0 && afterSheetId !== undefined)
		throw new Error('The original sheet is unavailable.')
	const next = {
		...workbook,
		sheets: [
			...workbook.sheets.slice(0, index + 1),
			...sheets,
			...workbook.sheets.slice(index + 1),
		],
	}
	if (namedRanges.length) {
		const names = new Set(
			workbook.namedRanges?.map(({ name }) => name.toLowerCase()),
		)
		for (const range of namedRanges) {
			const key = workbookRangeNameSchema.parse(range.name).toLowerCase()
			if (names.has(key))
				throw new Error('A range already uses the name ' + range.name + '.')
			if (!resolveWorkbookNamedRange(next, range))
				throw new Error('An imported named range is unavailable.')
			names.add(key)
		}
		next.namedRanges = [...(workbook.namedRanges ?? []), ...namedRanges]
		if (next.namedRanges.length > 100)
			throw new Error(
				'Importing these ranges would exceed the named range limit.',
			)
	}
	const content = JSON.stringify(next)
	if (new TextEncoder().encode(content).byteLength > 65536)
		throw new Error('Adding these sheets would exceed the workbook size limit.')
	doc.transact(() => replaceWorkbook(doc, next), workbookEditOrigin)
}

export async function renameCollaborativeWorkbookSheet(
	doc: Y.Doc,
	sheetId: string,
	proposedName: string,
) {
	const rewriteReferences = await loadWorkbookSheetReferenceRewriter()
	const workbook = readCollaborativeWorkbook(doc)
	if (!renameWorkbookSheet(workbook, sheetId, proposedName, rewriteReferences))
		return
	const sheets = doc.getMap<SheetStructure>('workbook-sheets')
	const cells = doc.getMap<WorkbookSheet['cells'][string]>('workbook-cells')
	const renamed = workbook.sheets.find((sheet) => sheet.id === sheetId)!
	doc.transact(() => {
		sheets.set(sheetId, { ...sheets.get(sheetId)!, name: renamed.name })
		for (const sheet of workbook.sheets) {
			for (const [key, cell] of Object.entries(sheet.cells)) {
				const id = sheet.id + ':' + key
				if (cells.get(id)?.input !== cell.input) cells.set(id, cell)
			}
		}
	}, workbookEditOrigin)
}

export function moveCollaborativeWorkbookSheet(
	doc: Y.Doc,
	move: WorkbookSheetMove,
) {
	const sheets = doc.getMap<SheetStructure>('workbook-sheets')
	const array = doc.getArray<string>('workbook-order')
	const entries = array.toArray()
	const order = [...new Set(entries)].filter((id) => sheets.has(id))
	const { from, to } = workbookSheetMoveIndexes(order, move)
	if (from === to) return
	doc.transact(() => {
		for (let index = entries.length - 1; index >= 0; index--)
			if (entries[index] === move.sheet_id) array.delete(index, 1)
		const anchor = array.toArray().indexOf(move.anchor_sheet_id)
		array.insert(anchor + Number(move.position === 'after'), [move.sheet_id])
	}, workbookEditOrigin)
}

export function setCollaborativeWorkbookSheetTabColor(
	doc: Y.Doc,
	sheetId: string,
	color: string | null,
) {
	const workbook = readCollaborativeWorkbook(doc)
	if (!setWorkbookSheetTabColor(workbook, sheetId, color)) return
	const tabColors = doc.getMap<string>('workbook-tab-colors')
	const next = workbook.sheets.find((sheet) => sheet.id === sheetId)?.tabColor
	doc.transact(() => {
		if (next) tabColors.set(sheetId, next)
		else tabColors.delete(sheetId)
	}, workbookEditOrigin)
}

export function setCollaborativeWorkbookSheetHidden(
	doc: Y.Doc,
	sheetId: string,
	hidden: boolean,
) {
	const workbook = readCollaborativeWorkbook(doc)
	if (!setWorkbookSheetHidden(workbook, sheetId, hidden)) return
	const map = doc.getMap<true>('workbook-hidden-sheets')
	doc.transact(() => {
		if (hidden) map.set(sheetId, true)
		else map.delete(sheetId)
	}, workbookEditOrigin)
}

export function setCollaborativeWorkbookGridlines(
	doc: Y.Doc,
	sheetId: string,
	visible: boolean,
) {
	if (!doc.getMap<SheetStructure>('workbook-sheets').has(sheetId))
		throw new Error('This sheet is no longer available.')
	const hidden = doc.getMap<true>('workbook-hidden-gridlines')
	doc.transact(() => {
		if (visible) hidden.delete(sheetId)
		else if (!hidden.has(sheetId)) hidden.set(sheetId, true)
	}, workbookEditOrigin)
}

export function resizeCollaborativeWorkbookColumn(
	doc: Y.Doc,
	change: WorkbookColumnResize | Array<WorkbookColumnResize>,
) {
	const workbook = readCollaborativeWorkbook(doc)
	const changes = (Array.isArray(change) ? change : [change]).filter((change) =>
		resizeWorkbookColumn(workbook, change),
	)
	if (!changes.length) return
	const widths = doc.getMap<number>('workbook-column-widths')
	doc.transact(() => {
		for (const { sheet_id, column_id, width } of changes) {
			const key = sheet_id + ':' + column_id
			if (width === null) widths.delete(key)
			else widths.set(key, width)
		}
	}, workbookEditOrigin)
}

export function resizeCollaborativeWorkbookRow(
	doc: Y.Doc,
	change: WorkbookRowResize | Array<WorkbookRowResize>,
) {
	const workbook = readCollaborativeWorkbook(doc)
	const changes = (Array.isArray(change) ? change : [change]).filter((change) =>
		resizeWorkbookRow(workbook, change),
	)
	if (!changes.length) return
	const heights = doc.getMap<number>('workbook-row-heights')
	doc.transact(() => {
		for (const { sheet_id, row_id, height } of changes) {
			const key = sheet_id + ':' + row_id
			if (height === null) heights.delete(key)
			else heights.set(key, height)
		}
	}, workbookEditOrigin)
}

export function appendCollaborativeWorkbookLine(
	doc: Y.Doc,
	sheetId: string,
	axis: WorkbookAxis,
	count = 1,
) {
	const workbook = readCollaborativeWorkbook(doc)
	const limit = axis === 'rows' ? 1000 : 100
	if (!Number.isInteger(count) || count < 1 || count > limit)
		throw new Error('Enter a valid number of ' + axis + ' to add.')
	const ids = Array.from({ length: count }, () => crypto.randomUUID())
	appendWorkbookLines(workbook, { sheet_id: sheetId, axis, ids })
	doc.transact(() => {
		workbookAxisTail(doc, sheetId, axis).push(ids)
	}, workbookEditOrigin)
}

export function importCollaborativeWorkbookData(
	doc: Y.Doc,
	data: WorkbookDataImport,
) {
	const workbook = readCollaborativeWorkbook(doc)
	const { sheetId } = data
	const { rows, columns, results } = applyWorkbookDataImport(
		workbook,
		data,
		() => crypto.randomUUID(),
	)

	writeWorkbookCellsAndGrowth(doc, sheetId, rows, columns, results)
}

export type WorkbookRangePaste = {
	sheetId: string
	expectedRows: ReadonlyArray<string>
	expectedColumns: ReadonlyArray<string>
	rows: Array<string>
	columns: Array<string>
	updates: Array<WorkbookCellUpdate>
	dropdowns?: Array<WorkbookDropdown>
	conditionalFormats?: Array<WorkbookConditionalFormat>
	merges?: Array<WorkbookMerge>
}

export function pasteCollaborativeWorkbookCells(
	doc: Y.Doc,
	{
		sheetId,
		expectedRows,
		expectedColumns,
		rows,
		columns,
		updates,
		dropdowns = [],
		conditionalFormats = [],
		merges = [],
	}: WorkbookRangePaste,
) {
	const workbook = readCollaborativeWorkbook(doc)
	const sheet = workbook.sheets.find(({ id }) => id === sheetId)
	if (
		!sheet ||
		sheet.rows.length !== expectedRows.length ||
		sheet.columns.length !== expectedColumns.length ||
		sheet.rows.some((id, index) => id !== expectedRows[index]) ||
		sheet.columns.some((id, index) => id !== expectedColumns[index])
	)
		throw new Error('The sheet layout changed. Paste the cells again.')
	if (rows.length)
		appendWorkbookLines(workbook, {
			sheet_id: sheetId,
			axis: 'rows',
			ids: rows,
		})
	if (columns.length)
		appendWorkbookLines(workbook, {
			sheet_id: sheetId,
			axis: 'columns',
			ids: columns,
		})
	for (const rule of dropdowns)
		setWorkbookDropdownRule(workbook, sheetId, rule.id, rule, false)
	const results = prepareWorkbookCellWrites(workbook, sheet, updates, 'Pasting')
	if (dropdowns.length)
		assertWorkbookDropdownValues(
			workbook,
			sheet,
			Object.entries(sheet.cells).map(([key, cell]) => ({
				key,
				input: cell.input,
			})),
		)
	for (const rule of conditionalFormats)
		addPastedConditionalFormat(workbook, sheet, rule)
	const newMerges = merges.filter(
		(merge) =>
			!sheet.merges?.some(
				(existing) =>
					existing.firstRow === merge.firstRow &&
					existing.lastRow === merge.lastRow &&
					existing.firstColumn === merge.firstColumn &&
					existing.lastColumn === merge.lastColumn,
			),
	)
	if (newMerges.length)
		setWorkbookMerges(workbook, {
			sheet_id: sheetId,
			changes: newMerges.map((merge) => ({ id: merge.id, merge })),
		})
	const formatIds = new Set(conditionalFormats.map(({ id }) => id))
	const dropdownIds = new Set(dropdowns.map(({ id }) => id))
	writeWorkbookCellsAndGrowth(doc, sheetId, rows, columns, results, {
		merges: newMerges,
		dropdowns: sheet.dropdowns?.filter(({ id }) => dropdownIds.has(id)),
		conditionalFormats: sheet.conditionalFormats?.filter(({ id }) =>
			formatIds.has(id),
		),
	})
}

function writeWorkbookCellsAndGrowth(
	doc: Y.Doc,
	sheetId: string,
	rows: Array<string>,
	columns: Array<string>,
	results: ReadonlyMap<string, WorkbookSheet['cells'][string] | undefined>,
	rules?: Pick<WorkbookSheet, 'dropdowns' | 'conditionalFormats' | 'merges'>,
) {
	const cells = doc.getMap<WorkbookSheet['cells'][string]>('workbook-cells')
	doc.transact(() => {
		if (rows.length) workbookAxisTail(doc, sheetId, 'rows').push(rows)
		if (columns.length) workbookAxisTail(doc, sheetId, 'columns').push(columns)
		for (const [key, next] of results) {
			const id = sheetId + ':' + key
			if (next) cells.set(id, next)
			else cells.delete(id)
		}
		for (const merge of rules?.merges ?? [])
			doc
				.getMap<WorkbookMerge>('workbook-merges')
				.set(sheetId + ':' + merge.id, merge)
		for (const rule of rules?.dropdowns ?? [])
			doc
				.getMap<WorkbookDropdown>('workbook-dropdowns')
				.set(sheetId + ':' + rule.id, rule)
		for (const rule of rules?.conditionalFormats ?? [])
			doc
				.getMap<WorkbookConditionalFormat>('workbook-conditional-formats')
				.set(sheetId + ':' + rule.id, rule)
	}, workbookEditOrigin)
}

export type WorkbookCellRangeMove = {
	from: {
		sheetId: string
		rows: ReadonlyArray<string>
		columns: ReadonlyArray<string>
	}
	expectedCells?: Readonly<Record<string, WorkbookSheet['cells'][string]>>
	to: { sheetId: string; row: string; column: string }
}

export async function moveCollaborativeWorkbookRange(
	doc: Y.Doc,
	{ from, to, expectedCells }: WorkbookCellRangeMove,
) {
	const [rewrite, offsetFormula] = await Promise.all([
		loadWorkbookRangeMoveReferenceRewriter(),
		loadWorkbookFormulaOffsetter(),
	])
	const workbook = readCollaborativeWorkbook(doc)
	const source = workbook.sheets.find(({ id }) => id === from.sheetId)
	const destination = workbook.sheets.find(({ id }) => id === to.sheetId)
	if (!source || !destination)
		throw new Error('This sheet is no longer available.')
	const top = source.rows.indexOf(from.rows[0]!)
	const left = source.columns.indexOf(from.columns[0]!)
	const row = destination.rows.indexOf(to.row)
	const column = destination.columns.indexOf(to.column)
	const height = from.rows.length
	const width = from.columns.length
	if (
		top < 0 ||
		left < 0 ||
		row < 0 ||
		column < 0 ||
		from.rows.some((id, index) => id !== source.rows[top + index]) ||
		from.columns.some((id, index) => id !== source.columns[left + index])
	)
		throw new Error('The sheet layout changed. Cut the cells again.')
	if (
		expectedCells &&
		from.rows.some((rowId) =>
			from.columns.some((columnId) => {
				const key = rowId + ':' + columnId
				return (
					JSON.stringify(source.cells[key]) !==
					JSON.stringify(expectedCells[key])
				)
			}),
		)
	)
		throw new Error('The cut cells changed. Cut them again before pasting.')
	if (source === destination && top === row && left === column) return

	for (const [axis, end] of [
		['rows', row + height],
		['columns', column + width],
	] as const) {
		const count = end - destination[axis].length
		if (count > 0) {
			if (end > (axis === 'rows' ? 1000 : 100))
				throw new Error('The moved cells do not fit on this sheet.')
			appendWorkbookLines(workbook, {
				sheet_id: destination.id,
				axis,
				ids: Array.from({ length: count }, () => crypto.randomUUID()),
			})
		}
	}

	const sourceBounds = {
		top,
		bottom: top + height - 1,
		left,
		right: left + width - 1,
	}
	const destinationBounds = {
		top: row,
		bottom: row + height - 1,
		left: column,
		right: column + width - 1,
	}

	function mergesWithin(sheet: WorkbookSheet, bounds: typeof sourceBounds) {
		return (sheet.merges ?? []).filter((merge) => {
			const firstRow = sheet.rows.indexOf(merge.firstRow)
			const lastRow = sheet.rows.indexOf(merge.lastRow)
			const firstColumn = sheet.columns.indexOf(merge.firstColumn)
			const lastColumn = sheet.columns.indexOf(merge.lastColumn)
			if (
				lastRow < bounds.top ||
				firstRow > bounds.bottom ||
				lastColumn < bounds.left ||
				firstColumn > bounds.right
			)
				return false
			if (
				firstRow < bounds.top ||
				lastRow > bounds.bottom ||
				firstColumn < bounds.left ||
				lastColumn > bounds.right
			)
				throw new Error('Select the whole merged range to move these cells.')
			return true
		})
	}

	const sourceMerges = mergesWithin(source, sourceBounds)
	const movedMerges = sourceMerges.map((merge) => ({
		id: merge.id,
		...destinationAnchors(destination, {
			top: source.rows.indexOf(merge.firstRow),
			bottom: source.rows.indexOf(merge.lastRow),
			left: source.columns.indexOf(merge.firstColumn),
			right: source.columns.indexOf(merge.lastColumn),
		}),
	}))
	const moveRangeReference = <T extends Omit<WorkbookNamedRange, 'name'>>(
		range: T,
	): T => {
		if (range.sheetId !== source.id) return range
		const location = resolveWorkbookNamedRange(workbook, range)
		if (
			!location ||
			location.top < sourceBounds.top ||
			location.bottom > sourceBounds.bottom ||
			location.left < sourceBounds.left ||
			location.right > sourceBounds.right
		)
			return range
		return {
			...range,
			sheetId: destination.id,
			...destinationAnchors(destination, location),
		}
	}

	workbook.namedRanges = workbook.namedRanges?.map(moveRangeReference)
	for (const sheet of workbook.sheets)
		sheet.dropdowns = sheet.dropdowns?.map((rule) => {
			if (!rule.source) return rule
			const next = moveRangeReference(rule.source)
			return next === rule.source ? rule : { ...rule, source: next }
		})

	function destinationAnchors(
		sheet: WorkbookSheet,
		bounds: typeof sourceBounds,
	) {
		return {
			firstRow: sheet.rows[row + bounds.top - top]!,
			lastRow: sheet.rows[row + bounds.bottom - top]!,
			firstColumn: sheet.columns[column + bounds.left - left]!,
			lastColumn: sheet.columns[column + bounds.right - left]!,
		}
	}
	const sourceMergeIds = new Set(sourceMerges.map(({ id }) => id))
	source.merges = source.merges?.filter(({ id }) => !sourceMergeIds.has(id))
	const destinationMergeIds = new Set(
		mergesWithin(destination, destinationBounds).map(({ id }) => id),
	)
	destination.merges = destination.merges?.filter(
		({ id }) => !destinationMergeIds.has(id),
	)

	const move = {
		from: { sheet: source.name, ...sourceBounds },
		to: { sheet: destination.name, row, column },
	}
	type Bounds = typeof sourceBounds
	type Rule = WorkbookDropdown | WorkbookConditionalFormat

	function splitRule(rule: Rule, sheet: WorkbookSheet, selection: Bounds) {
		const bounds = {
			top: sheet.rows.indexOf(rule.firstRow),
			bottom: sheet.rows.indexOf(rule.lastRow),
			left: sheet.columns.indexOf(rule.firstColumn),
			right: sheet.columns.indexOf(rule.lastColumn),
		}
		const overlap = {
			top: Math.max(bounds.top, selection.top),
			bottom: Math.min(bounds.bottom, selection.bottom),
			left: Math.max(bounds.left, selection.left),
			right: Math.min(bounds.right, selection.right),
		}
		if (overlap.top > overlap.bottom || overlap.left > overlap.right) return
		const remaining = [
			{ ...bounds, bottom: overlap.top - 1 },
			{ ...bounds, top: overlap.bottom + 1 },
			{ ...overlap, left: bounds.left, right: overlap.left - 1 },
			{ ...overlap, left: overlap.right + 1, right: bounds.right },
		].filter(({ top, bottom, left, right }) => top <= bottom && left <= right)
		return { bounds, overlap, remaining }
	}

	function placeRule<T extends Rule>(
		rule: T,
		original: Bounds,
		piece: Bounds,
		originalSheet: WorkbookSheet,
		newSheet: WorkbookSheet,
		id: string,
		moved: boolean,
	): T {
		const rowOffset = moved ? row - top : 0
		const columnOffset = moved ? column - left : 0
		const next = {
			...rule,
			id,
			firstRow: newSheet.rows[piece.top + rowOffset]!,
			lastRow: newSheet.rows[piece.bottom + rowOffset]!,
			firstColumn: newSheet.columns[piece.left + columnOffset]!,
			lastColumn: newSheet.columns[piece.right + columnOffset]!,
		}
		if ('kind' in next && next.kind === 'formula')
			next.value = rewrite(
				offsetFormula(
					next.value,
					piece.left - original.left,
					piece.top - original.top,
				),
				originalSheet.name,
				move,
				newSheet.name,
			)
		return next
	}

	function moveRules<T extends Rule>(
		rules: Array<T>,
		source: WorkbookSheet,
		destination: WorkbookSheet,
	) {
		const retained: Array<T> = []
		const moved: Array<T> = []
		for (const rule of rules) {
			const split = splitRule(rule, source, sourceBounds)
			if (!split) {
				retained.push(rule)
				continue
			}
			for (const [index, piece] of split.remaining.entries())
				retained.push(
					placeRule(
						rule,
						split.bounds,
						piece,
						source,
						source,
						index === 0 ? rule.id : crypto.randomUUID(),
						false,
					),
				)
			moved.push(
				placeRule(
					rule,
					split.bounds,
					split.overlap,
					source,
					destination,
					split.remaining.length ? crypto.randomUUID() : rule.id,
					true,
				),
			)
		}
		return { retained, moved }
	}

	const movedDropdowns = moveRules(source.dropdowns ?? [], source, destination)
	source.dropdowns = movedDropdowns.retained
	destination.dropdowns = [
		...(destination.dropdowns ?? []).flatMap((rule) => {
			const split = splitRule(rule, destination, destinationBounds)
			if (!split) return [rule]
			return split.remaining.map((piece, index) =>
				placeRule(
					rule,
					split.bounds,
					piece,
					destination,
					destination,
					index === 0 ? rule.id : crypto.randomUUID(),
					false,
				),
			)
		}),
		...movedDropdowns.moved,
	]
	const movedFormats = moveRules(
		source.conditionalFormats ?? [],
		source,
		destination,
	)
	source.conditionalFormats = movedFormats.retained
	for (const rule of movedFormats.moved
		.sort(compareWorkbookConditionalRules)
		.reverse()) {
		const existing = destination.conditionalFormats ?? []
		destination.conditionalFormats = [
			...existing,
			placeWorkbookConditionalRule(rule, existing, 'top'),
		]
	}
	for (const sheet of new Set([source, destination])) {
		if (
			(sheet.dropdowns?.length ?? 0) > 50 ||
			(sheet.conditionalFormats?.length ?? 0) > 50
		)
			throw new Error('Moving these cells would exceed the sheet’s rule limit.')
		if (!sheet.dropdowns?.length) sheet.dropdowns = undefined
		if (!sheet.conditionalFormats?.length) sheet.conditionalFormats = undefined
	}

	const entries = from.rows.flatMap((id, y) =>
		from.columns.map((columnId, x) => {
			const key = id + ':' + columnId
			const target =
				destination.rows[row + y] + ':' + destination.columns[column + x]
			const cell = source.cells[key]
			delete source.cells[key]
			return { target, cell }
		}),
	)
	for (const sheet of workbook.sheets) {
		for (const [key, cell] of Object.entries(sheet.cells)) {
			if (cell.format === 'text' || !cell.input.startsWith('=')) continue
			const input = rewrite(cell.input, sheet.name, move)
			if (input !== cell.input) sheet.cells[key] = { ...cell, input }
		}
	}
	for (const { target, cell } of entries) {
		if (!cell) {
			delete destination.cells[target]
			continue
		}
		const input =
			cell.format !== 'text' && cell.input.startsWith('=')
				? rewrite(cell.input, source.name, move, destination.name)
				: cell.input
		destination.cells[target] = { ...cell, input }
	}
	if (movedMerges.length)
		setWorkbookMerges(workbook, {
			sheet_id: destination.id,
			changes: movedMerges.map((merge) => ({ id: merge.id, merge })),
		})
	assertWorkbookDropdownValues(
		workbook,
		destination,
		entries.map(({ target }) => ({
			key: target,
			input: destination.cells[target]?.input,
		})),
	)
	if (new TextEncoder().encode(JSON.stringify(workbook)).byteLength > 65536)
		throw new Error('Moving these cells would exceed the workbook size limit.')
	doc.transact(() => replaceWorkbook(doc, workbook), workbookEditOrigin)
}

export function setCollaborativeWorkbookFreeze(
	doc: Y.Doc,
	sheetId: string,
	axis: 'row' | 'column',
	count: boolean | number,
) {
	if (!doc.getMap<SheetStructure>('workbook-sheets').has(sheetId)) return
	const frozen = doc.getMap<true | number>('workbook-frozen')
	const key = sheetId + ':' + axis
	const value = count === 1 ? true : count
	doc.transact(() => {
		if (value && frozen.get(key) !== value) frozen.set(key, value)
		else if (!value && frozen.has(key)) frozen.delete(key)
	}, workbookEditOrigin)
}

export function setCollaborativeWorkbookChart(
	doc: Y.Doc,
	sheetId: string,
	chartId: string,
	chart: WorkbookChart | null,
) {
	const workbook = readCollaborativeWorkbook(doc)
	if (!setWorkbookChart(workbook, sheetId, chartId, chart)) return
	const chartMap = doc.getMap<WorkbookChart>('workbook-charts')
	const key = sheetId + ':' + chartId
	const next = workbook.sheets
		.find((sheet) => sheet.id === sheetId)
		?.charts?.find(({ id }) => id === chartId)
	doc.transact(() => {
		if (next) chartMap.set(key, next)
		else chartMap.delete(key)
	}, workbookEditOrigin)
}

export function addCollaborativeWorkbookNamedRange(
	doc: Y.Doc,
	range: WorkbookNamedRange,
) {
	const workbook = readCollaborativeWorkbook(doc)
	const map = doc.getMap<WorkbookNamedRange>('workbook-named-ranges')
	const key = workbookRangeNameSchema.parse(range.name).toLowerCase()
	if (map.has(key)) throw new Error('A range already uses that name.')
	if (!setWorkbookNamedRange(workbook, { name: range.name, range })) return
	const next = workbook.namedRanges?.find(
		(item) => item.name.toLowerCase() === key,
	)
	if (next) doc.transact(() => map.set(key, next), workbookEditOrigin)
}

export function changeCollaborativeWorkbookNamedRange(
	doc: Y.Doc,
	name: string,
	range: Omit<WorkbookNamedRange, 'name'> | null,
) {
	const key = workbookRangeNameSchema.parse(name).toLowerCase()
	const map = doc.getMap<WorkbookNamedRange>('workbook-named-ranges')
	if (!map.has(key)) throw new Error('That named range was removed.')
	const workbook = readCollaborativeWorkbook(doc)
	if (!setWorkbookNamedRange(workbook, { name, range })) return
	const next = workbook.namedRanges?.find(
		(item) => item.name.toLowerCase() === key,
	)
	doc.transact(() => {
		if (next) map.set(key, next)
		else map.delete(key)
	}, workbookEditOrigin)
}

export function setWorkbookConditionalFormat(
	doc: Y.Doc,
	sheetId: string,
	id: string,
	rule: WorkbookConditionalFormat | null,
	placement?: WorkbookConditionalRulePlacement,
) {
	const workbook = readCollaborativeWorkbook(doc)
	if (!setWorkbookConditionalFormatRule(workbook, sheetId, id, rule, placement))
		return
	const map = doc.getMap<WorkbookConditionalFormat>(
		'workbook-conditional-formats',
	)
	const rules = workbook.sheets.find(
		(sheet) => sheet.id === sheetId,
	)?.conditionalFormats
	doc.transact(() => {
		if (!rule) map.delete(sheetId + ':' + id)
		for (const next of rules ?? []) {
			const key = sheetId + ':' + next.id
			if (next.id === id || map.get(key)?.priority !== next.priority)
				map.set(key, next)
		}
	}, workbookEditOrigin)
}

function addPastedConditionalFormat(
	workbook: ReturnType<typeof readCollaborativeWorkbook>,
	sheet: WorkbookSheet,
	rule: WorkbookConditionalFormat,
) {
	setWorkbookConditionalFormatRule(
		workbook,
		sheet.id,
		rule.id,
		placeWorkbookConditionalRule(rule, sheet.conditionalFormats ?? [], 'top'),
	)
}

export function pasteCollaborativeWorkbookConditionalFormats(
	doc: Y.Doc,
	sheetId: string,
	rules: Array<WorkbookConditionalFormat>,
) {
	const workbook = readCollaborativeWorkbook(doc)
	const sheet = workbook.sheets.find((item) => item.id === sheetId)
	if (!sheet) throw new Error('This sheet is no longer available.')
	const ids = new Set(rules.map((rule) => rule.id))
	for (const rule of rules) addPastedConditionalFormat(workbook, sheet, rule)
	const map = doc.getMap<WorkbookConditionalFormat>(
		'workbook-conditional-formats',
	)
	doc.transact(() => {
		for (const rule of sheet.conditionalFormats ?? []) {
			if (ids.has(rule.id)) map.set(sheetId + ':' + rule.id, rule)
		}
	}, workbookEditOrigin)
}

export function setWorkbookDropdown(
	doc: Y.Doc,
	sheetId: string,
	id: string,
	value: WorkbookDropdown | null,
) {
	const workbook = readCollaborativeWorkbook(doc)
	if (!setWorkbookDropdownRule(workbook, sheetId, id, value)) return
	const map = doc.getMap<WorkbookDropdown>('workbook-dropdowns')
	const key = sheetId + ':' + id
	const next = workbook.sheets
		.find((sheet) => sheet.id === sheetId)
		?.dropdowns?.find((item) => item.id === id)
	doc.transact(() => {
		if (next) map.set(key, next)
		else map.delete(key)
	}, workbookEditOrigin)
}

export function pasteCollaborativeWorkbookDropdowns(
	doc: Y.Doc,
	sheetId: string,
	rules: Array<WorkbookDropdown>,
) {
	const workbook = readCollaborativeWorkbook(doc)
	const sheet = workbook.sheets.find((item) => item.id === sheetId)
	if (!sheet) throw new Error('This sheet is no longer available.')
	for (const rule of rules)
		setWorkbookDropdownRule(workbook, sheetId, rule.id, rule, false)
	assertWorkbookDropdownValues(
		workbook,
		sheet,
		Object.entries(sheet.cells).map(([key, cell]) => ({
			key,
			input: cell.input,
		})),
	)
	const ids = new Set(rules.map((rule) => rule.id))
	const map = doc.getMap<WorkbookDropdown>('workbook-dropdowns')
	doc.transact(() => {
		for (const rule of sheet.dropdowns ?? []) {
			if (ids.has(rule.id)) map.set(sheetId + ':' + rule.id, rule)
		}
	}, workbookEditOrigin)
}

export function setCollaborativeWorkbookPivot(
	doc: Y.Doc,
	sheetId: string,
	id: string,
	pivot: WorkbookPivot | null,
) {
	const workbook = readCollaborativeWorkbook(doc)
	if (!setWorkbookPivot(workbook, sheetId, id, pivot)) return
	const pivotMap = doc.getMap<WorkbookPivot>('workbook-pivots')
	const key = sheetId + ':' + id
	const next = workbook.sheets
		.find((sheet) => sheet.id === sheetId)
		?.pivots?.find((item) => item.id === id)
	doc.transact(() => {
		if (next) pivotMap.set(key, next)
		else pivotMap.delete(key)
	}, workbookEditOrigin)
}

export function setCollaborativeWorkbookFilterView(
	doc: Y.Doc,
	sheetId: string,
	id: string,
	view: WorkbookFilterView | null,
) {
	const workbook = readCollaborativeWorkbook(doc)
	setWorkbookFilterView(workbook, { sheet_id: sheetId, view_id: id, view })
	const map = doc.getMap<WorkbookFilterView>('workbook-filter-views')
	const key = sheetId + ':' + id
	const saved = workbook.sheets
		.find((sheet) => sheet.id === sheetId)
		?.filterViews?.find((view) => view.id === id)
	doc.transact(() => {
		if (saved) map.set(key, saved)
		else map.delete(key)
	}, workbookEditOrigin)
}

export function setCollaborativeWorkbookLineVisibility(
	doc: Y.Doc,
	change: WorkbookLineVisibility,
) {
	const workbook = readCollaborativeWorkbook(doc)
	setWorkbookLineVisibility(workbook, change)
	const map = doc.getMap<true>('workbook-hidden-lines')
	const sheet = workbook.sheets.find(({ id }) => id === change.sheet_id)!
	const rows = change.axis === 'row'
	const hidden = new Set(rows ? sheet.hiddenRows : sheet.hiddenColumns)
	doc.transact(() => {
		for (const id of rows ? sheet.rows : sheet.columns) {
			const key = change.sheet_id + ':' + change.axis + ':' + id
			if (hidden.has(id)) {
				if (!map.has(key)) map.set(key, true)
			} else if (map.has(key)) map.delete(key)
		}
	}, workbookEditOrigin)
}

export function setCollaborativeWorkbookLineGroup(
	doc: Y.Doc,
	change: WorkbookLineGroupChange,
) {
	const workbook = readCollaborativeWorkbook(doc)
	setWorkbookLineGroup(workbook, change)
	const map = doc.getMap<WorkbookLineGroup>('workbook-line-groups')
	const key = change.sheet_id + ':' + change.group_id
	doc.transact(() => {
		if (change.group) map.set(key, change.group)
		else map.delete(key)
	}, workbookEditOrigin)
}

export function setCollaborativeWorkbookMerges(
	doc: Y.Doc,
	change: WorkbookMergeChange,
) {
	const workbook = readCollaborativeWorkbook(doc)
	setWorkbookMerges(workbook, change)
	const map = doc.getMap<WorkbookMerge>('workbook-merges')
	doc.transact(() => {
		for (const { id, merge } of change.changes) {
			const key = change.sheet_id + ':' + id
			if (merge) map.set(key, merge)
			else map.delete(key)
		}
	}, workbookEditOrigin)
}

function readCollaborativeWorkbook(doc: Y.Doc): WorkspaceWorkbook {
	const sheets = doc.getMap<SheetStructure>('workbook-sheets')
	const order = [
		...new Set(doc.getArray<string>('workbook-order').toArray()),
	].filter((id) => sheets.has(id))
	function readLineSizes(name: string) {
		const sets = new Map<string, Record<string, number>>()
		for (const [key, size] of doc.getMap<number>(name)) {
			const [sheetId, id] = key.split(':')
			const sizes = sets.get(sheetId!) ?? {}
			sizes[id!] = size
			sets.set(sheetId!, sizes)
		}
		return sets
	}
	const columnWidths = readLineSizes('workbook-column-widths')
	const rowHeights = readLineSizes('workbook-row-heights')
	const hiddenGridlines = doc.getMap<true>('workbook-hidden-gridlines')
	const hiddenSheets = doc.getMap<true>('workbook-hidden-sheets')
	const tabColors = doc.getMap<string>('workbook-tab-colors')
	// Concurrent hides can affect the last two visible tabs. Keep the first tab available.
	const visibleFallback = order.every((id) => hiddenSheets.has(id))
		? order[0]
		: undefined
	const frozen = doc.getMap<true | number>('workbook-frozen')
	const charts = new Map<string, Array<WorkbookChart>>()
	for (const [key, chart] of doc.getMap<WorkbookChart>('workbook-charts')) {
		const sheetId = key.slice(0, key.indexOf(':'))
		const sheetCharts = charts.get(sheetId) ?? []
		sheetCharts.push(chart)
		charts.set(sheetId, sheetCharts)
	}
	const conditionalFormats = new Map<string, Array<WorkbookConditionalFormat>>()
	for (const [key, rule] of doc.getMap<WorkbookConditionalFormat>(
		'workbook-conditional-formats',
	)) {
		const sheetId = key.slice(0, key.indexOf(':'))
		const rules = conditionalFormats.get(sheetId) ?? []
		rules.push(rule)
		conditionalFormats.set(sheetId, rules)
	}
	const dropdowns = new Map<string, Array<WorkbookDropdown>>()
	for (const [key, rule] of doc.getMap<WorkbookDropdown>(
		'workbook-dropdowns',
	)) {
		const sheetId = key.slice(0, key.indexOf(':'))
		const rules = dropdowns.get(sheetId) ?? []
		rules.push(rule)
		dropdowns.set(sheetId, rules)
	}
	const pivots = new Map<string, Array<WorkbookPivot>>()
	for (const [key, pivot] of doc.getMap<WorkbookPivot>('workbook-pivots')) {
		const sheetId = key.slice(0, key.indexOf(':'))
		const items = pivots.get(sheetId) ?? []
		items.push(pivot)
		pivots.set(sheetId, items)
	}
	const filterViews = new Map<string, Array<WorkbookFilterView>>()
	for (const [key, view] of doc.getMap<WorkbookFilterView>(
		'workbook-filter-views',
	)) {
		const sheetId = key.slice(0, key.indexOf(':'))
		const views = filterViews.get(sheetId) ?? []
		views.push(view)
		filterViews.set(sheetId, views)
	}
	const contents = new Map<string, WorkbookSheet['cells']>()
	for (const [id, cell] of doc.getMap<WorkbookSheet['cells'][string]>(
		'workbook-cells',
	)) {
		const separator = id.indexOf(':')
		const sheetId = id.slice(0, separator)
		const cells = contents.get(sheetId) ?? {}
		cells[id.slice(separator + 1)] = cell
		contents.set(sheetId, cells)
	}
	const namedRanges = [
		...doc.getMap<WorkbookNamedRange>('workbook-named-ranges').values(),
	].sort((a, b) => a.name.localeCompare(b.name))
	const merges = new Map<string, Array<WorkbookMerge>>()
	for (const [key, merge] of doc.getMap<WorkbookMerge>('workbook-merges')) {
		const sheetId = key.slice(0, key.indexOf(':'))
		const ranges = merges.get(sheetId) ?? []
		ranges.push(merge)
		merges.set(sheetId, ranges)
	}
	const lineGroups = new Map<string, Array<WorkbookLineGroup>>()
	for (const [key, group] of doc.getMap<WorkbookLineGroup>(
		'workbook-line-groups',
	)) {
		const sheetId = key.slice(0, key.indexOf(':'))
		const groups = lineGroups.get(sheetId) ?? []
		groups.push(group)
		lineGroups.set(sheetId, groups)
	}
	const hiddenLines = doc.getMap<true>('workbook-hidden-lines')
	function hiddenAxis(
		sheetId: string,
		axis: 'row' | 'column',
		ids: Array<string>,
	) {
		const hidden = ids.filter((id) =>
			hiddenLines.has(sheetId + ':' + axis + ':' + id),
		)
		// Concurrent changes can hide all lines. Always keep the first one visible.
		if (hidden.length === ids.length) hidden.shift()
		return hidden.length ? hidden : undefined
	}
	return workspaceWorkbookSchema.parse({
		version: 1,
		namedRanges: namedRanges.length ? namedRanges : undefined,
		sheets: order.map((id) => {
			const sheet = sheets.get(id)!
			const rows = readWorkbookAxis(doc, sheet, 'rows')
			const columns = readWorkbookAxis(doc, sheet, 'columns')
			return {
				...sheet,
				rows,
				columns,
				hiddenRows: hiddenAxis(id, 'row', rows),
				hiddenColumns: hiddenAxis(id, 'column', columns),
				merges: merges.get(id)?.sort((a, b) => a.id.localeCompare(b.id)),
				lineGroups: lineGroups
					.get(id)
					?.sort((a, b) => a.id.localeCompare(b.id)),
				columnWidths: columnWidths.get(id),
				rowHeights: rowHeights.get(id),
				hidden: id === visibleFallback ? undefined : hiddenSheets.get(id),
				hideGridlines: hiddenGridlines.get(id),
				tabColor: tabColors.get(id),
				frozenRow: frozen.get(id + ':row'),
				frozenColumn: frozen.get(id + ':column'),
				charts: charts.get(id)?.sort((a, b) => a.id.localeCompare(b.id)),
				conditionalFormats: conditionalFormats
					.get(id)
					?.sort(compareWorkbookConditionalRules),
				dropdowns: dropdowns
					.get(id)
					?.sort(
						(a, b) =>
							b.createdAt.localeCompare(a.createdAt) ||
							a.id.localeCompare(b.id),
					),
				pivots: pivots.get(id)?.sort((a, b) => a.id.localeCompare(b.id)),
				filterViews: filterViews
					.get(id)
					?.sort(
						(a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
					),
				cells: contents.get(id) ?? {},
			}
		}),
	})
}

type Presentation = ReturnType<typeof readWorkspacePresentation>
type Slide = Presentation['slides'][number]

function presentationNoteText(doc: Y.Doc, slide: Slide, fragment: number) {
	return doc.getText(
		`presentation-note:${slide.id}:${presentationRevealIds(slide)[fragment] ?? fragment}`,
	)
}

function synchronizePresentationNotes(
	doc: Y.Doc,
	slide: Slide,
	previousCount: number,
) {
	const next = presentationNoteCues(slide.notes)
	for (let index = 0; index < Math.max(next.length, previousCount); index++) {
		replaceCollaborativeText(
			presentationNoteText(doc, slide, index),
			next[index] ?? '',
		)
	}
}

export function initializePresentationNotes(doc: Y.Doc) {
	const initialized = doc.getMap<boolean>('presentation-notes')
	doc.transact(() => {
		for (const slide of doc.getMap<Slide>('presentation-slides').values()) {
			if (initialized.has(slide.id)) continue
			synchronizePresentationNotes(doc, slide, 0)
			initialized.set(slide.id, true)
		}
	})
}

function readSlideNotes(doc: Y.Doc, slide: Slide) {
	if (!doc.getMap<boolean>('presentation-notes').has(slide.id))
		return slide.notes
	const original = presentationNoteCues(slide.notes)
	let notes = slide.notes
	for (
		let index = 0;
		index < Math.max(original.length, slide.fragments?.length ?? 1);
		index++
	) {
		const text = presentationNoteText(doc, slide, index).toString()
		if (text !== (original[index] ?? ''))
			notes = replacePresentationNoteCue(notes, index, text)
	}
	return notes
}

function writePresentationSlide(
	doc: Y.Doc,
	slides: Y.Map<Slide>,
	slide: Slide,
) {
	const current = slides.get(slide.id)
	const fields = doc.getMap<string>('presentation-slide-fields')
	const storedNotes = current && readSlideNotes(doc, current)
	if (
		storedNotes !== slide.notes ||
		JSON.stringify(current?.revealIds) !== JSON.stringify(slide.revealIds)
	) {
		synchronizePresentationNotes(
			doc,
			slide,
			presentationNoteCues(storedNotes).length,
		)
		doc.getMap<boolean>('presentation-notes').set(slide.id, true)
	}
	if (!current) {
		fields.delete(slide.id + ':title')
		fields.delete(slide.id + ':html')
		slides.set(slide.id, slide)
		return
	}
	// Keep independently editable fields separate from the reveal and cue layout.
	for (const field of ['title', 'html'] as const) {
		const key = slide.id + ':' + field
		if ((fields.get(key) ?? current[field]) !== slide[field])
			fields.set(key, slide[field])
	}
	if (
		current.sceneId !== slide.sceneId ||
		current.time !== slide.time ||
		JSON.stringify(current.fragments) !== JSON.stringify(slide.fragments) ||
		JSON.stringify(current.revealIds) !== JSON.stringify(slide.revealIds) ||
		current.notes !== slide.notes
	)
		slides.set(slide.id, { ...slide, title: current.title, html: current.html })
}

function removePresentationSlide(doc: Y.Doc, slides: Y.Map<Slide>, id: string) {
	const fields = doc.getMap<string>('presentation-slide-fields')
	fields.delete(id + ':title')
	fields.delete(id + ':html')
	slides.delete(id)
}

function replacePresentation(doc: Y.Doc, presentation: Presentation) {
	const slides = doc.getMap<Slide>('presentation-slides')
	const order = doc.getArray<string>('presentation-order')
	const settings = doc.getMap<
		| string
		| Presentation['timelineFile']
		| Presentation['viewport']
		| Presentation['importDiagnostics']
		| Presentation['dataSources']
	>('presentation-settings')
	const nextOrder = presentation.slides.map((slide) => slide.id)
	const ids = new Set(nextOrder)
	doc.transact(() => {
		if (settings.get('timelineHtml') !== presentation.timelineHtml) {
			if (presentation.timelineHtml === undefined)
				settings.delete('timelineHtml')
			else settings.set('timelineHtml', presentation.timelineHtml)
		}
		if (
			JSON.stringify(settings.get('timelineFile')) !==
			JSON.stringify(presentation.timelineFile)
		) {
			if (presentation.timelineFile)
				settings.set('timelineFile', presentation.timelineFile)
			else settings.delete('timelineFile')
		}
		if (
			JSON.stringify(settings.get('viewport')) !==
			JSON.stringify(presentation.viewport)
		) {
			if (presentation.viewport) settings.set('viewport', presentation.viewport)
			else settings.delete('viewport')
		}
		if (
			JSON.stringify(settings.get('importDiagnostics')) !==
			JSON.stringify(presentation.importDiagnostics)
		) {
			if (presentation.importDiagnostics)
				settings.set('importDiagnostics', presentation.importDiagnostics)
			else settings.delete('importDiagnostics')
		}
		if (
			JSON.stringify(settings.get('dataSources')) !==
			JSON.stringify(presentation.dataSources)
		) {
			if (presentation.dataSources)
				settings.set('dataSources', presentation.dataSources)
			else settings.delete('dataSources')
		}
		for (const id of slides.keys()) {
			if (!ids.has(id)) removePresentationSlide(doc, slides, id)
		}
		for (const slide of presentation.slides)
			writePresentationSlide(doc, slides, slide)
		const previous = order.toArray()
		if (previous.every((id, index) => id === nextOrder[index])) {
			const appended = nextOrder.slice(previous.length)
			if (appended.length) order.push(appended)
		} else {
			order.delete(0, order.length)
			order.push(nextOrder)
		}
	})
}

export function patchCollaborativePresentationSlide(
	doc: Y.Doc,
	operation: PresentationSlideOperation,
) {
	const next = readWorkspacePresentation(
		patchWorkspacePresentation(
			JSON.stringify(readCollaborativePresentation(doc)),
			[operation],
		),
	)
	const slides = doc.getMap<Slide>('presentation-slides')
	const order = doc.getArray<string>('presentation-order')
	doc.transact(() => {
		if (operation.kind === 'set-native-background') {
			const fields = doc.getMap<string>('presentation-slide-fields')
			for (const slide of next.slides) {
				const current = slides.get(slide.id)
				const key = slide.id + ':html'
				if (current && (fields.get(key) ?? current.html) !== slide.html)
					fields.set(key, slide.html)
			}
			return
		}
		if (operation.kind === 'move' || operation.kind === 'remove') {
			const ids = order.toArray()
			for (let index = ids.length - 1; index >= 0; index--)
				if (ids[index] === operation.id) order.delete(index)
		}
		if (operation.kind === 'move' || operation.kind === 'insert') {
			const index =
				operation.after_id === null
					? 0
					: order.toArray().indexOf(operation.after_id) + 1
			order.insert(index, [
				operation.kind === 'insert' ? operation.slide.id : operation.id,
			])
		}
		if (operation.kind === 'remove')
			removePresentationSlide(doc, slides, operation.id)
		if (operation.kind === 'insert' || operation.kind === 'update') {
			const id = operation.kind === 'insert' ? operation.slide.id : operation.id
			writePresentationSlide(
				doc,
				slides,
				next.slides.find((slide) => slide.id === id)!,
			)
		}
	})
}

export function updateCollaborativePresentationNote(
	doc: Y.Doc,
	slideId: string,
	fragment: number,
	text: string,
) {
	const slides = doc.getMap<Slide>('presentation-slides')
	const slide = slides.get(slideId)
	if (
		!slide ||
		!Number.isInteger(fragment) ||
		fragment < 0 ||
		fragment >= (slide.fragments?.length ?? 1)
	)
		return
	const previous = readSlideNotes(doc, slide)
	const notes = replacePresentationNoteCue(previous, fragment, text)
	if (notes.length > maxPresentationNotesLength || notes === (previous ?? ''))
		return
	doc.transact(() => {
		initializePresentationNotes(doc)
		replaceCollaborativeText(presentationNoteText(doc, slide, fragment), text)
	})
}

function readCollaborativePresentation(doc: Y.Doc): Presentation {
	const records = doc.getMap<Slide>('presentation-slides')
	const fields = doc.getMap<string>('presentation-slide-fields')
	const ids = new Set(doc.getArray<string>('presentation-order').toArray())
	return workspacePresentationSchema.parse({
		version: 1,
		timelineHtml: doc
			.getMap<string>('presentation-settings')
			.get('timelineHtml'),
		timelineFile: doc.getMap('presentation-settings').get('timelineFile'),
		viewport: doc.getMap('presentation-settings').get('viewport'),
		dataSources: doc.getMap('presentation-settings').get('dataSources'),
		importDiagnostics: doc
			.getMap('presentation-settings')
			.get('importDiagnostics'),
		slides: [...ids].flatMap((id) => {
			const slide = records.get(id)
			return slide
				? [
						{
							...slide,
							title: fields.get(id + ':title') ?? slide.title,
							html: fields.get(id + ':html') ?? slide.html,
							notes: readSlideNotes(doc, slide),
						},
					]
				: []
		}),
	})
}

export function createCollaborativeDocument(
	content: string,
	mediaType: string,
) {
	if (mediaType === workspacePresentationMediaType) {
		const presentation = readWorkspacePresentation(content)
		const doc = new Y.Doc()
		replacePresentation(doc, presentation)
		initializePresentationNotes(doc)
		return doc
	}
	if (mediaType === workspaceWorkbookMediaType) {
		const workbook = readWorkspaceWorkbook(content)
		const doc = new Y.Doc()
		replaceWorkbook(doc, workbook)
		return doc
	}
	if (mediaType !== workspacePageMediaType) {
		const doc = new Y.Doc()
		doc.getText('content').insert(0, content)
		return doc
	}
	const page = readWorkspacePage(content)
	if (!page) throw new Error('Invalid workspace page.')
	return prosemirrorJSONToYDoc(
		schema,
		pageBlocksToDocument(page.blocks),
		'default',
	)
}

export function collaborativeContent(doc: Y.Doc, mediaType: string) {
	if (mediaType === workspacePresentationMediaType)
		return JSON.stringify(readCollaborativePresentation(doc))
	if (mediaType === workspaceWorkbookMediaType)
		return JSON.stringify(readCollaborativeWorkbook(doc))
	if (mediaType !== workspacePageMediaType)
		return doc.getText('content').toString()
	const json = yDocToProsemirrorJSON(doc, 'default')
	const parsed = schema.nodeFromJSON(json)
	const ranks = doc.getMap<number>('page-block-ranks')
	const ordered = ranks.size ? projectPageBlockOrder(parsed, ranks) : parsed
	const content = writeWorkspacePage(pageDocumentToBlocks(ordered))
	if (!readWorkspacePage(content))
		throw new Error('Invalid shared page structure.')
	return content
}

function pageRanksBetween(
	count: number,
	left: number | undefined,
	right: number | undefined,
) {
	const start = left ?? (right === undefined ? -1 : right - count - 1)
	const end = right ?? start + count + 1
	const step = (end - start) / (count + 1)
	const ranks = Array.from(
		{ length: count },
		(_, index) => start + step * (index + 1),
	)
	return ranks.every(
		(rank, index) =>
			Number.isFinite(rank) && rank > (ranks[index - 1] ?? start) && rank < end,
	)
		? ranks
		: null
}

/** Add ranks for existing or newly inserted blocks without moving their text. */
export function initializePageBlockRanks(doc: Y.Doc) {
	const ranks = doc.getMap<number>('page-block-ranks')
	const fragment = doc.getXmlFragment('default')
	const ids = fragment.toArray().flatMap((block) => {
		const id = block instanceof Y.XmlElement && block.getAttribute('id')
		return typeof id === 'string' ? [id] : []
	})
	if (ids.every((id) => Number.isFinite(ranks.get(id)))) return
	const current = schema.nodeFromJSON(yDocToProsemirrorJSON(doc, 'default'))
	const ordered = pageDocumentToBlocks(projectPageBlockOrder(current, ranks))
	assignPageBlockRanks(
		ranks,
		ordered.map(({ id }) => id),
		ranks,
	)
}

function assignPageBlockRanks(
	ranks: Y.Map<number>,
	ids: ReadonlyArray<string>,
	keep: { get(id: string): number | undefined },
) {
	const assignments = new Map<string, number>()
	for (let index = 0; index < ids.length;) {
		if (Number.isFinite(keep.get(ids[index]!))) {
			index++
			continue
		}
		const start = index
		while (index < ids.length && !Number.isFinite(keep.get(ids[index]!)))
			index++
		const left = start > 0 ? keep.get(ids[start - 1]!) : undefined
		const right = index < ids.length ? keep.get(ids[index]!) : undefined
		const inserted = pageRanksBetween(index - start, left, right)
		if (!inserted) {
			assignments.clear()
			for (const [position, id] of ids.entries()) assignments.set(id, position)
			break
		}
		for (const [offset, rank] of inserted.entries())
			assignments.set(ids[start + offset]!, rank)
	}
	ranks.doc!.transact(() => {
		for (const [id, rank] of assignments)
			if (ranks.get(id) !== rank) ranks.set(id, rank)
	})
}

function retainIncreasingPageRanks(
	ids: ReadonlyArray<string>,
	ranks: Y.Map<number>,
) {
	// Pages are capped at 250 blocks. Keep the longest increasing sequence
	// in the requested order so unrelated blocks keep their concurrent moves.
	const lengths = new Array<number>(ids.length).fill(0)
	const previous = new Array<number>(ids.length).fill(-1)
	let best = -1
	for (const [index, id] of ids.entries()) {
		const rank = ranks.get(id)
		if (rank === undefined || !Number.isFinite(rank)) continue
		lengths[index] = 1
		for (let candidate = 0; candidate < index; candidate++) {
			if (!lengths[candidate] || ranks.get(ids[candidate]!)! >= rank) continue
			if (lengths[candidate]! + 1 <= lengths[index]!) continue
			lengths[index] = lengths[candidate]! + 1
			previous[index] = candidate
		}
		if (best < 0 || lengths[index]! > lengths[best]!) best = index
	}
	const keep = new Map<string, number>()
	for (let index = best; index >= 0; index = previous[index]!)
		keep.set(ids[index]!, ranks.get(ids[index]!)!)
	return keep
}

/** Move a group in a Page whose current blocks have an established rank. */
export function moveRankedPageBlocks(
	doc: Y.Doc,
	blockIds: ReadonlyArray<string>,
	beforeId: string | null,
	origin?: unknown,
) {
	const ranks = doc.getMap<number>('page-block-ranks')
	const current = schema.nodeFromJSON(yDocToProsemirrorJSON(doc, 'default'))
	const ordered = pageDocumentToBlocks(projectPageBlockOrder(current, ranks))
	const ids = ordered.map(({ id }) => id)
	const moving = new Set(blockIds)
	if (
		moving.size === 0 ||
		blockIds.some((id) => !ids.includes(id)) ||
		(beforeId !== null && (!ids.includes(beforeId) || moving.has(beforeId)))
	)
		throw new Error(
			'Choose Page blocks and a destination outside the selection.',
		)
	if (ids.some((id) => !Number.isFinite(ranks.get(id))))
		throw new Error('Page block order is still syncing.')
	const retained = ids.filter((id) => !moving.has(id))
	const selected = ids.filter((id) => moving.has(id))
	const index = beforeId === null ? retained.length : retained.indexOf(beforeId)
	const next = [
		...retained.slice(0, index),
		...selected,
		...retained.slice(index),
	]
	if (next.every((id, position) => id === ids[position])) return
	const left = index > 0 ? ranks.get(retained[index - 1]!) : undefined
	const right = beforeId === null ? undefined : ranks.get(beforeId)
	const inserted = pageRanksBetween(selected.length, left, right)
	doc.transact(() => {
		if (inserted) {
			for (const [offset, id] of selected.entries())
				ranks.set(id, inserted[offset]!)
		} else {
			for (const [position, id] of next.entries())
				if (ranks.get(id) !== position) ranks.set(id, position)
		}
	}, origin)
}

/** Change the smallest text range so concurrent insertions retain their identities. */
export function replaceCollaborativeText(text: Y.Text, value: string) {
	const previous = text.toString()
	let start = 0,
		end = 0
	while (
		start < previous.length &&
		start < value.length &&
		previous[start] === value[start]
	)
		start++
	while (
		end < previous.length - start &&
		end < value.length - start &&
		previous[previous.length - 1 - end] === value[value.length - 1 - end]
	)
		end++
	const remove = previous.length - start - end
	if (remove) text.delete(start, remove)
	const added = value.slice(start, value.length - end)
	if (added) text.insert(start, added)
}
/** Server-side agent edits operate on existing shared nodes, retaining anchor identities. */
export function replaceCollaborativeContent(
	doc: Y.Doc,
	mediaType: string,
	content: string,
) {
	if (mediaType === workspacePresentationMediaType) {
		replacePresentation(doc, readWorkspacePresentation(content))
		return
	}
	if (mediaType === workspaceWorkbookMediaType) {
		replaceWorkbook(doc, readWorkspaceWorkbook(content))
		return
	}
	if (mediaType !== workspacePageMediaType) {
		doc.transact(() =>
			replaceCollaborativeText(doc.getText('content'), content),
		)
		return
	}
	const page = readWorkspacePage(content)
	if (!page) throw new Error('Invalid workspace page.')
	const current = schema.nodeFromJSON(yDocToProsemirrorJSON(doc, 'default'))
	const ranks = doc.getMap<number>('page-block-ranks')
	const ordered = ranks.size ? projectPageBlockOrder(current, ranks) : current
	const positions = new Map(
		pageDocumentToBlocks(ordered).map(({ id }, index) => [id, index]),
	)
	let lastPosition = -1
	let reordered = false
	for (const { id } of page.blocks) {
		const position = positions.get(id)
		if (position === undefined) continue
		if (position < lastPosition) reordered = true
		lastPosition = position
	}
	const edited = schema.nodeFromJSON(pageBlocksToDocument(page.blocks))
	const storage =
		ordered === current && !reordered
			? edited
			: pageDocumentInStorageOrder(current, edited)
	doc.transact(() => {
		if (reordered) {
			initializePageBlockRanks(doc)
			const ids = page.blocks.map(({ id }) => id)
			assignPageBlockRanks(ranks, ids, retainIncreasingPageRanks(ids, ranks))
		}
		writePageStorageDocument(doc, storage)
	})
}

/** Apply a document already arranged in XML order, preserving retained nodes. */
export function writePageStorageDocument(
	doc: Y.Doc,
	storage: ProseMirrorNode,
	origin?: unknown,
	/**
	 * Y types paired with the ProseMirror nodes they last matched. A block whose
	 * mapped node is the incoming node is unchanged, so editors that keep this
	 * mapping current write in proportion to their edit.
	 */
	mapping: Parameters<typeof updateYFragment>[3]['mapping'] = new Map(),
) {
	const fragment = doc.getXmlFragment('default')
	const meta = { mapping, isOMark: new Map() }
	// Y stores a null attribute as a missing one.
	const idOf = (node: ProseMirrorNode): unknown => node.attrs.id ?? undefined
	const retainedIds = new Set<unknown>()
	storage.forEach((node) => retainedIds.add(idOf(node)))
	doc.transact(() => {
		// Align by Page ID before editing text. The generic fragment diff can
		// otherwise reuse a removed block for a changed neighbor of the same type.
		for (let index = fragment.length - 1; index >= 0; index--) {
			const block = fragment.get(index)
			if (
				!(block instanceof Y.XmlElement) ||
				!retainedIds.has(block.getAttribute('id'))
			) {
				mapping.delete(block)
				fragment.delete(index, 1)
			}
		}
		storage.forEach((next, _offset, index) => {
			const current = fragment.get(index)
			if (
				current instanceof Y.XmlElement &&
				current.getAttribute('id') === idOf(next)
			) {
				if (current.nodeName === next.type.name) {
					const mapped = mapping.get(current)
					if (mapped === next) return
					if (mapped && !Array.isArray(mapped) && mapped.eq(next)) {
						mapping.set(current, next)
						return
					}
					updateYFragment(doc, current, next, meta)
					return
				}
				mapping.delete(current)
				fragment.delete(index, 1)
			}
			const replacement = prosemirrorToYDoc(
				storage.type.create(null, next),
				'default',
			)
			try {
				const block = replacement.getXmlFragment('default').get(0)
				if (!(block instanceof Y.XmlElement))
					throw new Error('Invalid shared page structure.')
				const inserted = block.clone()
				fragment.insert(index, [inserted])
				updateYFragment(doc, inserted, next, meta)
			} finally {
				replacement.destroy()
			}
		})
		if (fragment.length > storage.childCount) {
			for (const block of fragment.slice(storage.childCount))
				mapping.delete(block)
			fragment.delete(storage.childCount, fragment.length - storage.childCount)
		}
	}, origin)
}
