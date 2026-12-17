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
