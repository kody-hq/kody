/** Move destinations in natural path order, so a folder sits above its children. */
export function sortMoveDestinations<T extends { name: string }>(
	destinations: ReadonlyArray<T>,
) {
	return [...destinations].sort((a, b) =>
		a.name.localeCompare(b.name, undefined, {
			numeric: true,
			sensitivity: 'base',
		}),
	)
}
