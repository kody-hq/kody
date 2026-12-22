/** The columns each admin list can sort on the server, by table column key. */
export const adminUserSortKeys = [
	'username',
	'email',
	'joined',
	'active',
] as const
export const adminOrgSortKeys = [
	'organization',
	'kind',
	'seats',
	'credits',
	'state',
	'created',
] as const

export type AdminListSort<Key extends string> = { id: Key; desc: boolean }
export type AdminUserSort = AdminListSort<(typeof adminUserSortKeys)[number]>
export type AdminOrgSort = AdminListSort<(typeof adminOrgSortKeys)[number]>

/** Reads `?sort=&desc=`; an unknown column keeps the list's own order. */
export function readAdminListSort<Key extends string>(
	search: Record<string, unknown>,
	keys: ReadonlyArray<Key>,
): AdminListSort<Key> | undefined {
	const id = keys.find((key) => key === search.sort)
	return id && { id, desc: search.desc === true || search.desc === 'true' }
}
