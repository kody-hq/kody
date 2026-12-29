import { buildPackageAppMountSegment as workspaceAppKey } from '@kody-internal/shared/public-urls.ts'
import type { PublicProfilePackageItem } from './community-public-types.ts'

// The primary app keeps the package's existing preferences and shortcuts.
// Each named app uses the same leaf@app segment as its launch URL.
export { workspaceAppKey }

export function workspaceAppEntries<T extends { name: string }>(
	item: T,
	namedAppIds: ReadonlyArray<string> = [],
): Array<T & { appId: string | null }> {
	return [
		{ ...item, appId: null },
		...namedAppIds.map((appId) => ({
			...item,
			appId,
			name: `${item.name} (${appId})`,
		})),
	]
}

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
					(order.get(workspaceAppKey(a)) ?? order.size) -
					(order.get(workspaceAppKey(b)) ?? order.size)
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
