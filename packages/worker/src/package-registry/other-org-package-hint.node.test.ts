import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { beforeEach, expect, test, vi } from 'vitest'
import { sessionRequestContext } from '#worker/test-support/request-context.ts'

const mocks = vi.hoisted(() => ({
	listOrgsForPerson: vi.fn(),
	loadOrgBindingForOrg: vi.fn(),
	readable: new Set<string>(),
	tokenOrgBinding: new Map<string, 'user' | 'org'>(),
}))

vi.mock('#worker/api-tokens/service.ts', () => ({
	getApiTokenRecord: async (input: { tokenId: string }) => {
		if (input.tokenId === 'token-broken') throw new Error('D1 read failed')
		const orgBinding = mocks.tokenOrgBinding.get(input.tokenId)
		return orgBinding ? { id: input.tokenId, org_binding: orgBinding } : null
	},
}))

vi.mock('#worker/orgs/repo.ts', () => ({
	listOrgsForPerson: (...args: Array<unknown>) =>
		mocks.listOrgsForPerson(...args),
	loadOrgBindingForOrg: (...args: Array<unknown>) =>
		mocks.loadOrgBindingForOrg(...args),
}))

vi.mock('#worker/authorization/authorize.ts', () => ({
	computeEffectivePermissions: async (input: {
		request: { org: { id: string } }
	}) => ({ orgId: input.request.org.id }),
	checkPermission: (
		access: { orgId: string },
		_permission: string,
		resource: { id: string },
	) => ({ allowed: mocks.readable.has(`${access.orgId}:${resource.id}`) }),
	packageResource: (input: { id: string; userId: string }) => input,
}))

const { describePackageInOtherOrgs, findReadablePackageInOtherOrgs } =
	await import('./other-org-package-hint.ts')

const personalOrg = ownerIdFromStored('user-1')
const teamOrg = ownerIdFromStored('org-team')
const otherTeamOrg = ownerIdFromStored('org-other')

type Row = { id: string; user_id: string; name: string; kody_id: string }

function createEnv(rows: Array<Row>) {
	const queries: Array<{ sql: string; binds: Array<unknown> }> = []
	const db = {
		async batch(statements: Array<{ all(): Promise<unknown> }>) {
			return await Promise.all(statements.map((statement) => statement.all()))
		},
		prepare(sql: string) {
			return {
				bind(...binds: Array<unknown>) {
					queries.push({ sql, binds })
					return {
						async all() {
							const [value, ...orgIds] = binds
							const byId = sql.includes('WHERE id = ?')
							return {
								results: rows.filter(
									(row) =>
										(byId ? row.id : row.kody_id) === value &&
										orgIds.includes(row.user_id),
								),
							}
						},
					}
				},
			}
		},
	}
	return { env: { APP_DB: db } as unknown as Env, queries }
}

function binding(orgId: string) {
	return {
		org: { id: orgId, slug: orgId },
		role: 'member',
	}
}

beforeEach(() => {
	mocks.listOrgsForPerson.mockReset()
	mocks.loadOrgBindingForOrg.mockReset()
	mocks.readable.clear()
	mocks.tokenOrgBinding.clear()
	mocks.loadOrgBindingForOrg.mockImplementation(
		async (_db: unknown, _personId: string, orgId: string) => binding(orgId),
	)
})

test('names the org package the caller can read, and only queries orgs the caller belongs to', async () => {
	mocks.listOrgsForPerson.mockResolvedValue([
		{ id: personalOrg },
		{ id: teamOrg },
	])
	mocks.readable.add(`${teamOrg}:pkg-team`)
	const { env, queries } = createEnv([
		{ id: 'pkg-team', user_id: teamOrg, name: '@team/crm', kody_id: 'crm' },
		{
			id: 'pkg-stranger',
			user_id: otherTeamOrg,
			name: '@stranger/crm',
			kody_id: 'crm',
		},
	])
	const names = await findReadablePackageInOtherOrgs({
		env,
		request: sessionRequestContext('user-1'),
		lookup: { kodyId: 'crm' },
	})
	expect(names).toEqual(['@team/crm'])
	expect(queries).toHaveLength(1)
	expect(queries[0]?.binds).toEqual(['crm', teamOrg])
	expect(describePackageInOtherOrgs(names)).toBe(
		' You can read it in another org you belong to: "@team/crm". Bind the connection to that org to use it; Kody does not switch orgs for you.',
	)
})

test('says nothing when the caller cannot read the package in its other org', async () => {
	mocks.listOrgsForPerson.mockResolvedValue([{ id: teamOrg }])
	const { env } = createEnv([
		{ id: 'pkg-team', user_id: teamOrg, name: '@team/crm', kody_id: 'crm' },
	])
	const names = await findReadablePackageInOtherOrgs({
		env,
		request: sessionRequestContext('user-1'),
		lookup: { packageId: 'pkg-team' },
	})
	expect(names).toEqual([])
	expect(describePackageInOtherOrgs(names)).toBe('')
})

test('skips an org the caller no longer has a binding to', async () => {
	mocks.listOrgsForPerson.mockResolvedValue([{ id: teamOrg }])
	mocks.readable.add(`${teamOrg}:pkg-team`)
	mocks.loadOrgBindingForOrg.mockResolvedValue(null)
	const { env } = createEnv([
		{ id: 'pkg-team', user_id: teamOrg, name: '@team/crm', kody_id: 'crm' },
	])
	expect(
		await findReadablePackageInOtherOrgs({
			env,
			request: sessionRequestContext('user-1'),
			lookup: { packageId: 'pkg-team' },
		}),
	).toEqual([])
})

test('does not query when the caller has no other org or no request', async () => {
	mocks.listOrgsForPerson.mockResolvedValue([{ id: personalOrg }])
	const { env, queries } = createEnv([])
	expect(
		await findReadablePackageInOtherOrgs({
			env,
			request: sessionRequestContext('user-1'),
			lookup: { kodyId: 'crm' },
		}),
	).toEqual([])
	expect(
		await findReadablePackageInOtherOrgs({
			env,
			request: null,
			lookup: { kodyId: 'crm' },
		}),
	).toEqual([])
	expect(queries).toHaveLength(0)
})

test('names the org package for a user-owned API token, which selects its org per request', async () => {
	mocks.listOrgsForPerson.mockResolvedValue([
		{ id: personalOrg },
		{ id: teamOrg },
	])
	mocks.readable.add(`${teamOrg}:pkg-team`)
	mocks.tokenOrgBinding.set('token-user', 'user')
	const { env } = createEnv([
		{ id: 'pkg-team', user_id: teamOrg, name: '@team/crm', kody_id: 'crm' },
	])
	const session = sessionRequestContext('user-1')
	const names = await findReadablePackageInOtherOrgs({
		env,
		request: {
			...session,
			credential: {
				...session.credential,
				kind: 'api-token',
				id: 'token-user',
			},
		},
		lookup: { kodyId: 'crm' },
	})
	expect(names).toEqual(['@team/crm'])
})

test('says nothing to an org-bound API token', async () => {
	mocks.listOrgsForPerson.mockResolvedValue([
		{ id: personalOrg },
		{ id: teamOrg },
	])
	mocks.readable.add(`${teamOrg}:pkg-team`)
	const { env, queries } = createEnv([
		{ id: 'pkg-team', user_id: teamOrg, name: '@team/crm', kody_id: 'crm' },
	])
	mocks.tokenOrgBinding.set('token-org', 'org')
	const session = sessionRequestContext('user-1')
	const names = await findReadablePackageInOtherOrgs({
		env,
		request: {
			...session,
			credential: { ...session.credential, kind: 'api-token', id: 'token-org' },
		},
		lookup: { kodyId: 'crm' },
	})
	expect(names).toEqual([])
	expect(queries).toEqual([])
})

test('splits a long org list across queries under the D1 parameter limit', async () => {
	const orgs = Array.from({ length: 150 }, (_, index) =>
		ownerIdFromStored(`org-${index}`),
	)
	mocks.listOrgsForPerson.mockResolvedValue([
		{ id: personalOrg },
		...orgs.map((id) => ({ id })),
	])
	mocks.readable.add(`${orgs[140]}:pkg-late`)
	const { env, queries } = createEnv([
		{ id: 'pkg-late', user_id: orgs[140]!, name: '@late/crm', kody_id: 'crm' },
	])
	const names = await findReadablePackageInOtherOrgs({
		env,
		request: sessionRequestContext('user-1'),
		lookup: { kodyId: 'crm' },
	})
	expect(names).toEqual(['@late/crm'])
	expect(queries.length).toBe(2)
	for (const query of queries)
		expect(query.binds.length).toBeLessThanOrEqual(100)
})

test('a failed read leaves the hint out instead of failing the lookup', async () => {
	mocks.listOrgsForPerson.mockResolvedValue([
		{ id: personalOrg },
		{ id: teamOrg },
	])
	const { env } = createEnv([])
	const session = sessionRequestContext('user-1')
	const names = await findReadablePackageInOtherOrgs({
		env,
		request: {
			...session,
			credential: {
				...session.credential,
				kind: 'api-token',
				id: 'token-broken',
			},
		},
		lookup: { kodyId: 'crm' },
	})
	expect(names).toEqual([])
})
