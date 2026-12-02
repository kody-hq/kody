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
 * Filter selected package ids by a case-insensitive substring query against
 * the option label, package id, and optional option keywords.
 */
export function filterAllowedPackages(
	selectedIds: ReadonlyArray<string>,
	byId: ReadonlyMap<string, ComboboxOption>,
	query: string,
): Array<string> {
	const needle = query.trim().toLocaleLowerCase()
	if (!needle) return [...selectedIds]
	return selectedIds.filter((packageId) => {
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
	checkedIds: ReadonlySet<string>,
): boolean | 'mixed' {
	if (pageIds.length === 0) return false
	let count = 0
	for (const id of pageIds) {
		if (checkedIds.has(id)) count += 1
	}
	if (count === 0) return false
	if (count === pageIds.length) return true
	return 'mixed'
}

/** Toggle all rows on the current page: deselect if all are checked, else select all. */
export function togglePageSelection(
	pageIds: ReadonlyArray<string>,
	checkedIds: ReadonlySet<string>,
): Set<string> {
	const next = new Set(checkedIds)
	const allChecked =
		pageIds.length > 0 && pageIds.every((id) => checkedIds.has(id))
	if (allChecked) {
		for (const id of pageIds) next.delete(id)
	} else {
		for (const id of pageIds) next.add(id)
	}
	return next
}

/** Toggle a single package row in the selection set. */
export function toggleRowSelection(
	packageId: string,
	checkedIds: ReadonlySet<string>,
): Set<string> {
	const next = new Set(checkedIds)
	if (next.has(packageId)) next.delete(packageId)
	else next.add(packageId)
	return next
}

/** Drop checked ids that are no longer in the allowed list. */
export function pruneCheckedIds(
	checkedIds: ReadonlySet<string>,
	selectedIds: ReadonlyArray<string>,
): Set<string> {
	const allowed = new Set(selectedIds)
	const next = new Set<string>()
	for (const id of checkedIds) {
		if (allowed.has(id)) next.add(id)
	}
	return next
}

/** Add a package id at the front so newly added packages appear on page 1. */
export function addAllowedPackageId(
	selectedIds: ReadonlyArray<string>,
	packageId: string,
): Array<string> {
	if (!packageId || selectedIds.includes(packageId)) return [...selectedIds]
	return [packageId, ...selectedIds]
}

/** Remove every package id present in `toRemove`. */
export function removeSelectedPackages(
	selectedIds: ReadonlyArray<string>,
	toRemove: ReadonlySet<string>,
): Array<string> {
	if (toRemove.size === 0) return [...selectedIds]
	return selectedIds.filter((id) => !toRemove.has(id))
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
