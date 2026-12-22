import { beforeEach, expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	binding: vi.fn(),
	personal: vi.fn(),
	capability: vi.fn(),
	operation: vi.fn(),
	request: null as unknown,
	ownerAuthority: true,
	permissionsError: null as unknown,
	packageRows: [] as Array<{ id: string; name: string }>,
	visible: new Set<string>(),
}))

vi.mock('#worker/orgs/repo.ts', () => ({
	loadOrgBindingForSlug: mocks.binding,
}))
vi.mock('#worker/orgs/is-personal-org.ts', () => ({
	isPersonalOrg: mocks.personal,
}))
vi.mock('#app/website-capability.ts', () => ({
	websiteCapabilityContext: () => ({
		callerContext: { user: { userId: 'u_jane' }, request: mocks.request },
	}),
	callCapabilityAsWebsite: (
		_ctx: unknown,
		capability: { name: string },
		args: unknown,
	) => mocks.capability(capability.name, args),
}))
vi.mock('#worker/authorization/authorize.ts', () => ({
	computeEffectivePermissions: async () => {
		if (mocks.permissionsError) throw mocks.permissionsError
		return { isOwner: mocks.ownerAuthority }
	},
	hasOwnerAuthority: (access: { isOwner: boolean }) => access.isOwner,
	checkOrgWide: () => ({ allowed: mocks.ownerAuthority }),
	resourceListScope: () => ({ kind: 'granted', ids: new Set() }),
	packageResource: (pkg: { id: string }) => ({ type: 'package', id: pkg.id }),
	canSeeResource: (_access: unknown, resource: { id: string }) =>
		mocks.visible.has(resource.id),
}))
vi.mock('#worker/credentials/credential-list.ts', () => ({
	listCredentialsForViewer: async () => [],
}))
vi.mock('#worker/credentials/credential-provider-bindings.ts', () => ({
	listCredentialProviderBindings: async () => [],
}))
vi.mock('#mcp/capabilities/registry.ts', () => ({
	getStaticRegistry: async () => ({
		capabilityMap: new Proxy(
			{},
			{ get: (_target, name) => ({ name: String(name) }) },
		),
	}),
}))
vi.mock('#worker/open-api/context.ts', () => ({
	createApiInvocationContext: () => ({}),
}))
vi.mock('#worker/open-api/invoke.ts', () => ({
	invokeApiOperation: (input: { operationId: string; params: unknown }) =>
		mocks.operation(input.operationId, input.params),
}))

const {
	createProfileTokenForUser,
	loadProfileGrantOptions,
	loadProfilesPageData,
	loadProfileTokens,
	revokeProfileTokenForUser,
	shortenProfileExpiryForUser,
} = await import('./profiles.ts')

const db = {
	prepare: () => ({
		bind: () => ({ all: async () => ({ results: mocks.packageRows }) }),
	}),
}

const base = {
	env: { APP_DB: db } as unknown as Env,
	request: new Request('https://kody.test/@acme/-/profiles'),
	user: {
		mcpUser: { userId: 'u_jane' },
		username: 'jane',
	} as never,
	orgSlug: 'acme',
}

function profileRow(id: string, parent: string | null, status: string) {
	return {
		id,
		name: id,
		parentProfileId: parent,
		actingUserId: 'u_jane',
		depth: parent ? 2 : 1,
		status,
		expiresAt: null,
		effectiveExpiresAt: null,
		revokedAt: null,
		createdAt: '2026-10-31T00:00:00.000Z',
		createdByProfileId: null,
		chain: [{ id, name: id }],
		grants: [],
	}
}

beforeEach(() => {
	vi.clearAllMocks()
	mocks.request = { org: { id: 'org_acme' } }
	mocks.ownerAuthority = true
	mocks.permissionsError = null
	mocks.packageRows = []
	mocks.visible = new Set()
	mocks.binding.mockResolvedValue({
		org: { id: 'org_acme', slug: 'acme' },
		role: 'owner',
	})
	mocks.personal.mockResolvedValue(false)
	mocks.capability.mockResolvedValue({
		profiles: [
			profileRow('root', null, 'revoked'),
			profileRow('child', 'root', 'parent_inactive'),
		],
	})
	mocks.operation.mockResolvedValue({
		tokens: [
			{
				id: 'tok_1',
				name: 'ci',
				profile_id: 'child',
				org_id: 'org_acme',
				status: 'active',
				scopes: ['org:read'],
				expires_at: '2026-11-01T00:00:00.000Z',
				max_expires_at: '2026-11-01T00:00:00.000Z',
				last_used_at: null,
				created_at: '2026-10-31T00:00:00.000Z',
			},
			{
				id: 'tok_plain',
				name: 'no profile',
				org_id: 'org_acme',
				status: 'active',
			},
			{
				id: 'tok_other',
				profile_id: 'x',
				org_id: 'org_other',
				status: 'active',
			},
		],
	})
})

test('an unknown org is not found', async () => {
	mocks.binding.mockResolvedValue(null)
	await expect(
		loadProfilesPageData({ ...base, allMembers: false }),
	).resolves.toEqual({
		notFound: true,
	})
})

test('Owners asking for every member pass all_members; members cannot', async () => {
	const data = await loadProfilesPageData({ ...base, allMembers: true })
	expect(mocks.capability).toHaveBeenCalledWith('profileList', {
		all_members: true,
	})
	expect(data).toMatchObject({
		allMembers: true,
		viewer: { isOwner: true },
	})
	if ('notFound' in data) throw new Error('expected the page')
	expect(data.profiles.map((profile) => profile.status)).toEqual([
		'revoked',
		'parent_inactive',
	])
	expect(mocks.operation).not.toHaveBeenCalled()
	const tokens = await loadProfileTokens(base)
	expect(tokens).toMatchObject([{ id: 'tok_1' }])

	mocks.binding.mockResolvedValue({
		org: { id: 'org_acme', slug: 'acme' },
		role: 'member',
	})
	mocks.ownerAuthority = false
	const member = await loadProfilesPageData({ ...base, allMembers: true })
	expect(mocks.capability).toHaveBeenLastCalledWith('profileList', {})
	expect(member).toMatchObject({
		allMembers: false,
		viewer: { isOwner: false },
	})
})

test('a refused list becomes a page message instead of a crash', async () => {
	mocks.capability.mockRejectedValue(
		Object.assign(new Error('You need profile:manage.'), { code: 'forbidden' }),
	)
	const data = await loadProfilesPageData({ ...base, allMembers: false })
	expect(data).toMatchObject({
		profiles: [],
		listError: 'You need profile:manage.',
	})
})

test('a failed permission read degrades to listError instead of rejecting', async () => {
	mocks.permissionsError = Object.assign(
		new Error('Permission store unavailable.'),
		{ code: 'forbidden' },
	)
	const data = await loadProfilesPageData({ ...base, allMembers: true })
	expect(data).toMatchObject({
		allMembers: false,
		viewer: { isOwner: false },
		profiles: [],
		listError: 'Permission store unavailable.',
	})
	expect(mocks.capability).not.toHaveBeenCalled()
})

test('a later expiry surfaces profile_expiry_extension', async () => {
	mocks.capability.mockRejectedValue(
		Object.assign(new Error('Expiry can only move earlier.'), {
			code: 'profile_expiry_extension',
		}),
	)
	await expect(
		shortenProfileExpiryForUser({
			...base,
			profileId: 'root',
			expiresAt: '2027-01-01T00:00:00.000Z',
		}),
	).resolves.toMatchObject({ ok: false, error: 'profile_expiry_extension' })
	expect(mocks.capability).toHaveBeenCalledWith('profileUpdate', {
		profile_id: 'root',
		expires_at: '2027-01-01T00:00:00.000Z',
	})
})

test('profile tokens mint through tokenCreate with profile_id and revoke only bound tokens', async () => {
	mocks.operation.mockImplementation(async (operationId: string) =>
		operationId === 'tokenCreate'
			? { id: 'tok_new', token: 'kody_secret_value' }
			: operationId === 'tokenList'
				? {
						tokens: [
							{
								id: 'tok_1',
								profile_id: 'child',
								org_id: 'org_acme',
								status: 'active',
							},
							{ id: 'tok_plain', org_id: 'org_acme', status: 'active' },
						],
					}
				: { id: 'tok_1', status: 'revoked' },
	)
	const created = await createProfileTokenForUser({
		...base,
		profileId: 'child',
		name: 'ci',
		scopes: ['org:read'],
		lifetime: 'short',
	})
	expect(created).toEqual({
		ok: true,
		tokenId: 'tok_new',
		token: 'kody_secret_value',
	})
	expect(mocks.operation).toHaveBeenCalledWith(
		'tokenCreate',
		expect.objectContaining({ profile_id: 'child', scopes: ['org:read'] }),
	)

	await expect(
		revokeProfileTokenForUser({ ...base, tokenId: 'tok_plain' }),
	).resolves.toMatchObject({ ok: false })
	expect(mocks.operation).not.toHaveBeenCalledWith(
		'tokenRevoke',
		expect.anything(),
	)
	await expect(
		revokeProfileTokenForUser({ ...base, tokenId: 'tok_1' }),
	).resolves.toMatchObject({ ok: true })
	expect(mocks.operation).toHaveBeenCalledWith('tokenRevoke', {
		token_id: 'tok_1',
	})
})

test('package grant options omit packages the caller cannot see', async () => {
	mocks.request = { org: { id: 'org_acme' } }
	mocks.packageRows = [
		{ id: 'pkg_open', name: 'open' },
		{ id: 'pkg_private', name: 'private' },
	]
	mocks.visible = new Set(['pkg_open'])
	const options = await loadProfileGrantOptions(base)
	if ('notFound' in options) throw new Error('expected options')
	expect(
		options
			.filter((option) => option.resourceType === 'package')
			.map((option) => option.resourceId),
	).toEqual(['pkg_open'])
})
