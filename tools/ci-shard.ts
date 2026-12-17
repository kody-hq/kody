export function parseCiShard(value: string | undefined) {
	if (!value) return undefined
	const match = /^(\d+)\/(\d+)$/.exec(value)
	const current = Number(match?.[1])
	const total = Number(match?.[2])
	if (
		!Number.isSafeInteger(current) ||
		!Number.isSafeInteger(total) ||
		current < 1 ||
		current > total
	) {
		throw new Error(`Invalid CI shard: ${value}; expected index/total`)
	}
	return { current, total }
}

export function allocateTestShards<T>(
	files: ReadonlyArray<{ value: T; key: string; weight: number }>,
	slots: ReadonlyArray<number>,
) {
	const bins = slots.map((workers) => ({
		workers,
		weight: 0,
		files: [] as Array<T>,
	}))
	for (const file of files.toSorted(
		(a, b) =>
			b.weight - a.weight || (a.key < b.key ? -1 : Number(a.key > b.key)),
	)) {
		const bin = bins.reduce((best, candidate) =>
			(candidate.weight + file.weight) / candidate.workers <
			(best.weight + file.weight) / best.workers
				? candidate
				: best,
		)
		bin.files.push(file.value)
		bin.weight += file.weight
	}
	return bins.map((bin) => bin.files)
}
