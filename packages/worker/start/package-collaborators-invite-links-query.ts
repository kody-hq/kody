import { createPageQuery } from './page-query.ts'
import { loadPackageInviteLinks } from '#start/server/invite-links'

export const packageInviteLinksQuery = createPageQuery(
	'loadPackageInviteLinks',
	async ({
		data,
		signal,
	}: {
		data: { username: string; kodyId: string }
		signal: AbortSignal
	}) => (await loadPackageInviteLinks({ data, signal })).links,
	{ staleTime: 10_000, freshAuthorization: true },
)
