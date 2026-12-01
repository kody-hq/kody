import { expect, test } from 'vitest'
import {
	addAllowedPackageId,
	filterAllowedPackages,
	formatAccessBadge,
	formatAccessSummary,
	getPageSelectAllState,
	paginateAllowedPackages,
	pruneCheckedIds,
	removeSelectedPackages,
	togglePageSelection,
	toggleRowSelection,
} from './allowed-packages-state.ts'
import type { ComboboxOption } from './combobox.tsx'

function makeOptions(count: number): Map<string, ComboboxOption> {
	const map = new Map<string, ComboboxOption>()
	for (let i = 1; i <= count; i += 1) {
		const id = `pkg_${String(i).padStart(3, '0')}`
		map.set(id, {
			id,
			label: `acme-package-${String(i).padStart(3, '0')}`,
			keywords: [id, `Service ${i}`],
		})
	}
	return map
}

test('filterAllowedPackages matches label, id, and keywords case-insensitively', () => {
	const byId = makeOptions(5)
	const ids = [...byId.keys(), 'pkg_unknown']

	expect(filterAllowedPackages(ids, byId, '')).toEqual(ids)
	expect(filterAllowedPackages(ids, byId, '   ')).toEqual(ids)
	expect(filterAllowedPackages(ids, byId, 'PACKAGE-003')).toEqual(['pkg_003'])
	expect(filterAllowedPackages(ids, byId, 'pkg_unknown')).toEqual([
		'pkg_unknown',
	])
	expect(filterAllowedPackages(ids, byId, 'service 4')).toEqual(['pkg_004'])
	expect(filterAllowedPackages(ids, byId, 'no-such-pkg')).toEqual([])
})

test('paginateAllowedPackages pages 220 items at 10 per page and clamps out-of-range pages', () => {
	const ids = Array.from({ length: 220 }, (_, i) => `pkg_${i + 1}`)

	const page1 = paginateAllowedPackages(ids, 1, 10)
	expect(page1.page).toBe(1)
	expect(page1.totalPages).toBe(22)
	expect(page1.total).toBe(220)
	expect(page1.showingCount).toBe(10)
	expect(page1.items[0]).toBe('pkg_1')
	expect(page1.items[9]).toBe('pkg_10')

	const page22 = paginateAllowedPackages(ids, 22, 10)
	expect(page22.page).toBe(22)
	expect(page22.showingCount).toBe(10)
	expect(page22.items[0]).toBe('pkg_211')

	const clampedHigh = paginateAllowedPackages(ids, 99, 10)
	expect(clampedHigh.page).toBe(22)

	const clampedLow = paginateAllowedPackages(ids, 0, 10)
	expect(clampedLow.page).toBe(1)

	const empty = paginateAllowedPackages([], 3, 10)
	expect(empty).toEqual({
		items: [],
		page: 1,
		totalPages: 1,
		total: 0,
		showingCount: 0,
	})
})

test('selection helpers support row toggle, page select-all, mixed state, pruning, and bulk remove', () => {
	const page1 = ['pkg_1', 'pkg_2', 'pkg_3']
	const page2 = ['pkg_4', 'pkg_5']
	let checked = new Set<string>()

	expect(getPageSelectAllState(page1, checked)).toBe(false)
	expect(getPageSelectAllState([], checked)).toBe(false)

	checked = toggleRowSelection('pkg_2', checked)
	expect(getPageSelectAllState(page1, checked)).toBe('mixed')

	checked = togglePageSelection(page1, checked)
	expect(getPageSelectAllState(page1, checked)).toBe(true)
	expect(getPageSelectAllState(page2, checked)).toBe(false)

	// Selecting page 2 keeps page 1 selected.
	checked = togglePageSelection(page2, checked)
	expect([...checked].sort()).toEqual([
		'pkg_1',
		'pkg_2',
		'pkg_3',
		'pkg_4',
		'pkg_5',
	])

	// Toggling page 1 when fully selected only deselects page 1.
	checked = togglePageSelection(page1, checked)
	expect([...checked].sort()).toEqual(['pkg_4', 'pkg_5'])

	// Bulk remove drops checked ids from selected list.
	const remaining = removeSelectedPackages([...page1, ...page2], checked)
	expect(remaining).toEqual(page1)

	// Prune removes ids no longer present in selected.
	expect([...pruneCheckedIds(checked, remaining)]).toEqual([])
})

test('addAllowedPackageId prepends unique ids without duplicating existing ones', () => {
	expect(addAllowedPackageId(['pkg_1', 'pkg_2'], 'pkg_3')).toEqual([
		'pkg_3',
		'pkg_1',
		'pkg_2',
	])
	expect(addAllowedPackageId(['pkg_1', 'pkg_2'], 'pkg_2')).toEqual([
		'pkg_1',
		'pkg_2',
	])
	expect(addAllowedPackageId(['pkg_1'], '')).toEqual(['pkg_1'])
})

test('formatAccessSummary and formatAccessBadge produce expected copy', () => {
	expect(formatAccessSummary(0)).toBe('Any package in this org can use it.')
	expect(formatAccessSummary(1)).toBe('Only 1 selected package can use it.')
	expect(formatAccessSummary(220)).toBe(
		'Only 220 selected packages can use it.',
	)
	expect(formatAccessBadge(1)).toBe('1 package')
	expect(formatAccessBadge(220)).toBe('220 packages')
})
