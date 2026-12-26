/** `DurableObjectStorage.list` over a Map: sorted keys, ranges and limits. */
export function listMemoryDurableObjectStorage(
	values: ReadonlyMap<string, unknown>,
	options: DurableObjectListOptions = {},
) {
	const { prefix, start, startAfter, end, limit } = options
	return new Map(
		[...values.entries()]
			.filter(
				([key]) =>
					(prefix === undefined || key.startsWith(prefix)) &&
					(start === undefined || key >= start) &&
					(startAfter === undefined || key > startAfter) &&
					(end === undefined || key < end),
			)
			.sort(([a], [b]) => (a < b ? -1 : 1))
			.slice(0, limit),
	)
}
