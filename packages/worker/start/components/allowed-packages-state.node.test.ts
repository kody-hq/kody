import { expect, test } from 'vitest'
import {
	buildPickerPackageIds,
	filterAllowedPackages,
	formatAccessBadge,
	formatAccessSummary,
	getPageSelectAllState,
	paginateAllowedPackages,
	toggleAllowedPackage,
	toggleAllowedPackagePage,
} from './allowed-packages-state.ts'
import type { ComboboxOption } from './combobox.tsx'

function makeOptions(count: number): Array<ComboboxOption> {
	const list: Array<ComboboxOption> = []
	for (let i = 1; i <= count; i += 1) {
		const id = `pkg_${String(i).padStart(3, '0')}`
		list.push({
			id,
			label: `acme-package-${String(i).padStart(3, '0')}`,
			keywords: [id, `Service ${i}`],
		})
	}
	return list
}

test('buildPickerPackageIds places unknown selected ids first and preserves stable option order across toggles', () => {
	const options = makeOptions(3)
	expect(buildPickerPackageIds(options, [])).toEqual([
		'pkg_001',
		'pkg_002',
		'pkg_003',
	])

	// Selecting a known package does not change its row position.
	expect(buildPickerPackageIds(options, ['pkg_003'])).toEqual([
		'pkg_001',
		'pkg_002',
		'pkg_003',
	])

	// Unknown selected ids appear at the top and duplicates are deduplicated.
	expect(
		buildPickerPackageIds(
			[...options, options[0]!],
			['pkg_unknown', 'pkg_002', 'pkg_unknown'],
		),
	).toEqual(['pkg_unknown', 'pkg_001', 'pkg_002', 'pkg_003'])
})

test('filterAllowedPackages matches label, id, and keywords across all eligible and unknown packages', () => {
	const options = makeOptions(5)
	const byId = new Map(options.map((option) => [option.id, option]))
	const ids = buildPickerPackageIds(options, ['pkg_unknown'])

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

test('toggleAllowedPackage and toggleAllowedPackagePage update selection without affecting other pages', () => {
	const page1 = ['pkg_1', 'pkg_2', 'pkg_3']
	const page2 = ['pkg_4', 'pkg_5']
	let selected: Array<string> = []

	expect(getPageSelectAllState(page1, new Set(selected))).toBe(false)
	expect(getPageSelectAllState([], new Set(selected))).toBe(false)

	// Checking adds, unchecking removes, blank ids are ignored.
	selected = toggleAllowedPackage(selected, 'pkg_2')
	expect(selected).toEqual(['pkg_2'])
	expect(getPageSelectAllState(page1, new Set(selected))).toBe('mixed')
	expect(toggleAllowedPackage(selected, '')).toEqual(['pkg_2'])

	// Page select-all fills remaining items on page 1.
	selected = toggleAllowedPackagePage(selected, page1)
	expect(selected).toEqual(['pkg_2', 'pkg_1', 'pkg_3'])
	expect(getPageSelectAllState(page1, new Set(selected))).toBe(true)
	expect(getPageSelectAllState(page2, new Set(selected))).toBe(false)

	// Selecting page 2 keeps page 1 selected.
	selected = toggleAllowedPackagePage(selected, page2)
	expect([...selected].sort()).toEqual([
		'pkg_1',
		'pkg_2',
		'pkg_3',
		'pkg_4',
		'pkg_5',
	])

	// Toggling page 1 when fully selected only deselects page 1.
	selected = toggleAllowedPackagePage(selected, page1)
	expect(selected).toEqual(['pkg_4', 'pkg_5'])

	// Unchecking a single row removes only that id.
	selected = toggleAllowedPackage(selected, 'pkg_4')
	expect(selected).toEqual(['pkg_5'])
})

test('formatAccessSummary and formatAccessBadge format counts clearly', () => {
	expect(formatAccessSummary(0)).toContain('Any package in this org')
	expect(formatAccessSummary(1)).toContain('Only 1 selected package')
	expect(formatAccessBadge(1)).toBe('1 package')
	expect(formatAccessSummary(2)).toContain('Only 2 selected packages')
	expect(formatAccessBadge(2)).toBe('2 packages')
})
