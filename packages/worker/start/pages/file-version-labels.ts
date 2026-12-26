type Version = { id: string; createdAt: string; author: string }

/**
 * The choices under "Current version", newest first. Labels are to the
 * minute in the viewer's time zone; versions saved in the same minute keep
 * their seconds, and versions saved in the same second are numbered in the
 * order they were saved. The head is left out when it is what "Current
 * version" already shows.
 */
export function listVersionChoices(
	revisions: Array<Version>,
	hiddenHeadId: string | null,
) {
	const thisYear = new Date().getFullYear()
	const format = (createdAt: string, seconds: boolean) => {
		const date = new Date(createdAt)
		return date.toLocaleString(undefined, {
			month: 'short',
			day: 'numeric',
			year: date.getFullYear() === thisYear ? undefined : 'numeric',
			hour: 'numeric',
			minute: '2-digit',
			second: seconds ? '2-digit' : undefined,
		})
	}
	const count = (labels: Array<string>) => {
		const counts = new Map<string, number>()
		for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1)
		return counts
	}
	const oldestFirst = [...revisions].sort(
		(a, b) =>
			a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
	)
	const perMinute = count(oldestFirst.map((r) => format(r.createdAt, false)))
	const times = oldestFirst.map(({ createdAt }) => {
		const minute = format(createdAt, false)
		return perMinute.get(minute)! > 1 ? format(createdAt, true) : minute
	})
	const perLabel = count(times)
	const seen = new Map<string, number>()
	return oldestFirst
		.map(({ id, createdAt, author }, index) => {
			const time = times[index]!
			const nth = (seen.get(time) ?? 0) + 1
			seen.set(time, nth)
			return {
				id,
				label: `${time}${perLabel.get(time)! > 1 ? ` (${nth})` : ''} · ${author}`,
				title: new Date(createdAt).toLocaleString(),
			}
		})
		.filter(({ id }) => id !== hiddenHeadId)
		.reverse()
}
