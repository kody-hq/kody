import type { ComboboxOption } from './combobox.tsx'

export const DEFAULT_ALLOWED_PACKAGES_PAGE_SIZE = 10

export type AllowedPackagesPage = {
	items: Array<string>
	page: number
	totalPages: number
	total: number
	showingCount: number
}

/**
 * Build the stable list of package ids to display: unknown selected ids first
 * (so missing locks stay visible and removable), followed by all eligible
 * option ids in their given order so toggling a checkbox never jumps rows.
 */
export function buildPickerPackageIds(
	options: ReadonlyArray<ComboboxOption>,
	selectedIds: ReadonlyArray<string>,
): Array<string> {
	const optionIds = new Set<string>()
	const known: Array<string> = []
	for (const option of options) {
		if (!optionIds.has(option.id)) {
			optionIds.add(option.id)
			known.push(option.id)
		}
	}
	const unknown: Array<string> = []
	const seenUnknown = new Set<string>()
	for (const id of selectedIds) {
		if (!optionIds.has(id) && !seenUnknown.has(id)) {
			seenUnknown.add(id)
			unknown.push(id)
		}
	}
	return [...unknown, ...known]
}

/**
 * Filter package ids by a case-insensitive substring query against the option
 * label, package id, and optional option keywords.
 */
export function filterAllowedPackages(
	packageIds: ReadonlyArray<string>,
	byId: ReadonlyMap<string, ComboboxOption>,
	query: string,
): Array<string> {
	const needle = query.trim().toLocaleLowerCase()
	if (!needle) return [...packageIds]
	return packageIds.filter((packageId) => {
		const option = byId.get(packageId)
		const haystack = [
			packageId,
			...(option ? [option.label, ...(option.keywords ?? [])] : []),
		]
		return haystack.some((entry) => entry.toLocaleLowerCase().includes(needle))
	})
}

/** Slice filtered package ids into a 1-based page of fixed size. */
export function paginateAllowedPackages(
	items: ReadonlyArray<string>,
	requestedPage: number,
	pageSize = DEFAULT_ALLOWED_PACKAGES_PAGE_SIZE,
): AllowedPackagesPage {
	const safePageSize = Math.max(1, Math.floor(pageSize))
	const total = items.length
	const totalPages = Math.max(1, Math.ceil(total / safePageSize))
	const page = Math.min(Math.max(1, Math.floor(requestedPage)), totalPages)
	const start = (page - 1) * safePageSize
	const slice = items.slice(start, start + safePageSize)
	return {
		items: slice,
		page,
		totalPages,
		total,
		showingCount: slice.length,
	}
}

/** Tri-state value for the select-all checkbox covering the current page. */
export function getPageSelectAllState(
	pageIds: ReadonlyArray<string>,
	selectedIds: ReadonlySet<string>,
): boolean | 'mixed' {
	if (pageIds.length === 0) return false
	let count = 0
	for (const id of pageIds) {
		if (selectedIds.has(id)) count += 1
	}
	if (count === 0) return false
	if (count === pageIds.length) return true
	return 'mixed'
}

/** Add or remove a single package id in the allowed-packages list. */
export function toggleAllowedPackage(
	selectedIds: ReadonlyArray<string>,
	packageId: string,
): Array<string> {
	if (!packageId) return [...selectedIds]
	if (selectedIds.includes(packageId)) {
		return selectedIds.filter((id) => id !== packageId)
	}
	return [...selectedIds, packageId]
}

/**
 * Toggle all rows on the current page in the allowed-packages list: uncheck
 * the page if every row on it is selected, otherwise add any unselected rows
 * while preserving selections on other pages.
 */
export function toggleAllowedPackagePage(
	selectedIds: ReadonlyArray<string>,
	pageIds: ReadonlyArray<string>,
): Array<string> {
	if (pageIds.length === 0) return [...selectedIds]
	const selectedSet = new Set(selectedIds)
	const allSelected = pageIds.every((id) => selectedSet.has(id))
	if (allSelected) {
		const pageSet = new Set(pageIds)
		return selectedIds.filter((id) => !pageSet.has(id))
	}
	const next = [...selectedIds]
	for (const id of pageIds) {
		if (!selectedSet.has(id)) {
			selectedSet.add(id)
			next.push(id)
		}
	}
	return next
}

/** Detail sentence describing how many packages can use a credential. */
export function formatAccessSummary(count: number): string {
	if (count <= 0) return 'Any package in this org can use it.'
	return count === 1
		? 'Only 1 selected package can use it.'
		: `Only ${count} selected packages can use it.`
}

/** Compact count badge label for the credentials list Access column. */
export function formatAccessBadge(count: number): string {
	return count === 1 ? '1 package' : `${count} packages`
}
