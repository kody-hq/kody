import {
	fixtureAccessRows,
	isActiveOrgQuery,
	isOrgBindingMembershipQuery,
	mockPersonalOrgBindingRow,
} from './org-binding-query.ts'

export function createFetchGatewayAccessDb(
	secretGrants: ReadonlySet<string>,
): D1Database {
	return {
		prepare(query: string) {
			const normalizedQuery = query.replace(/\s+/g, ' ').trim().toLowerCase()
			return {
				bind(...params: Array<unknown>) {
					return {
						async run() {
							return { meta: { changes: 1 } }
						},
						async first() {
							if (isActiveOrgQuery(normalizedQuery)) return { ok: 1 }
							if (
								normalizedQuery.startsWith(
									'select id from user_integrations ',
								) &&
								params[0] === 'user-123' &&
								params[1] === 'google'
							) {
								return { id: 'cred-integration' }
							}
							if (isOrgBindingMembershipQuery(normalizedQuery)) {
								return mockPersonalOrgBindingRow(String(params[1]), 'ada')
							}
							if (
								normalizedQuery.includes('where stable_user_id') &&
								params[0] !== 'user-123'
							) {
								throw new Error(
									'Account reverse-resolution must bind the acting userId.',
								)
							}
							return null
						},
						async all() {
							return {
								results: fixtureAccessRows(
									normalizedQuery,
									params,
									'user-123',
									[
										...Array.from(secretGrants, (resourceId) => ({
											resourceId,
											permission: 'secret:use' as const,
										})),
										{
											resourceId: 'cred-integration',
											permission: 'integration:use',
										},
									],
									true,
								),
								meta: { changes: 0 },
							}
						},
					}
				},
			}
		},
	} as unknown as D1Database
}
