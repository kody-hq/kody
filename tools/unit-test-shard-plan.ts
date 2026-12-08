type Suite = 'node-unit' | 'workers-unit'

export function unitTestShardPlan(cpus: number) {
	const node = Math.ceil(cpus / 2)
	const workers = cpus - node
	const split = (slots: number, count: number) =>
		Array.from(
			{ length: count },
			(_, index) => Math.floor(slots / count) + Number(index < slots % count),
		)
	return [
		{ suite: 'node-unit', slots: split(node, Math.min(2, node)) },
		{
			suite: 'workers-unit',
			slots: split(workers, Math.min(workers >= 6 ? 4 : 3, workers)),
		},
	] satisfies Array<{ suite: Suite; slots: Array<number> }>
}

export function allocateUnitTestShards<T>(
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

export function unitTestShardWeight(
	project: string,
	elapsedSeconds: number | undefined,
) {
	const collectionSeconds =
		project === 'workers-unit'
			? 12
			: project === 'workers-unit-runtime'
				? 3
				: 0.5
	return (
		collectionSeconds +
		(elapsedSeconds ?? (project.startsWith('workers-unit') ? 1 : 0.15))
	)
}
