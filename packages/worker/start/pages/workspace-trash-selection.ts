/**
 * What to select once `trashedId` leaves its folder: the next sibling in
 * natural name order, else the previous one, else the folder itself
 * (`undefined` at the root).
 */
export function selectionAfterTrash(
	files: ReadonlyArray<{ id: string; name: string; parentId?: string }>,
	trashedId: string,
) {
	const trashed = files.find((file) => file.id === trashedId)
	if (!trashed) return undefined
	const siblings = files
		.filter((file) => file.parentId === trashed.parentId)
		.sort((a, b) =>
			a.name.localeCompare(b.name, undefined, {
				numeric: true,
				sensitivity: 'base',
			}),
		)
	const index = siblings.findIndex((file) => file.id === trashedId)
	return (siblings[index + 1] ?? siblings[index - 1])?.id ?? trashed.parentId
}
