import type { PublicProfilePackageItem } from './community-public-types.ts'

export function filterWorkspaceApps<T extends PublicProfilePackageItem>(
	apps: ReadonlyArray<T>,
	options: {
		query: string
		visibility: string
		sort: string
		recent?: Array<string>
	},
): Array<T> {
	const search = options.query.trim().toLocaleLowerCase()
	const order = new Map(options.recent?.map((id, index) => [id, index]))
	return apps
		.filter(
			(app) =>
				(!search ||
					`${app.name} ${app.kodyId} ${app.description} ${app.tags.join(' ')}`
						.toLocaleLowerCase()
						.includes(search)) &&
				(options.visibility === 'all' ||
					(options.visibility === 'private' ? app.isPrivate : !app.isPrivate)),
		)
		.sort((a, b) => {
			if (options.sort === 'recent') {
				const diff =
					(order.get(a.kodyId) ?? order.size) -
					(order.get(b.kodyId) ?? order.size)
				if (diff) return diff
			}
			return options.sort === 'name'
				? a.name.localeCompare(b.name)
				: (options.sort === 'created'
						? b.createdAt.localeCompare(a.createdAt)
						: b.updatedAt.localeCompare(a.updatedAt)) ||
						a.name.localeCompare(b.name)
		})
}
