import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { beforeEach, expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import type { McpRegistrationAgent } from '#mcp/mcp-registration-agent.ts'
import type * as Authorize from '#worker/authorization/authorize.ts'

const mocks = vi.hoisted(() => ({
	access: null as Authorize.EffectivePermissions | null,
	computeEffectivePermissions: vi.fn(),
	packages: new Map<string, Record<string, unknown>>(),
	loadPackageSourceBySourceId: vi.fn(),
}))

vi.mock('#worker/authorization/authorize.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof Authorize>()
	return {
		...actual,
		computeEffectivePermissions: (...args: Array<unknown>) =>
			mocks.computeEffectivePermissions(...args),
	}
})

vi.mock('#worker/package-app-profile-host.ts', () => ({
	hasProfilePackageApp: async () => false,
}))

vi.mock('#worker/community/fork-listing-relation.ts', () => ({
	applySavedPackageForkListingAncestry: async ({
		records,
	}: {
		records: Array<unknown>
	}) => records,
}))

function findPackage(input: { userId: string; ref: string }) {
	const record = [...mocks.packages.values()].find(
		(candidate) => candidate.kodyId === input.ref || candidate.id === input.ref,
	)
	return record && record.userId === input.userId ? record : null
}

vi.mock('#worker/package-registry/repo.ts', () => ({
	getSavedPackageWithCommunityProvenanceById: async (
		_db: unknown,
		input: { userId: string; packageId: string },
	) => findPackage({ userId: input.userId, ref: input.packageId }),
	resolveSavedPackageRefWithCommunityProvenance: async (
		_db: unknown,
		input: { userId: string; ref: string },
	) => findPackage(input),
}))

vi.mock('#worker/package-registry/source.ts', () => ({
	loadPackageSourceBySourceId: (...args: Array<unknown>) =>
		mocks.loadPackageSourceBySourceId(...args),
	loadServingPackageSourceBySourceId: (...args: Array<unknown>) =>
		mocks.loadPackageSourceBySourceId(...args),
}))

const { resolvePackageIdentitySearch } =
	await import('./package-search-identity.ts')

const orgId = ownerIdFromStored('org-1')

function savedPackage(kodyId: string, id: string) {
	return {
		id,
		userId: orgId,
		kodyId,
		name: `@acme/${kodyId}`,
		description: `${kodyId} package`,
		tags: [],
		searchText: null,
		sourceId: `source-${kodyId}`,
		hasApp: false,
		hidden: false,
		isPrivate: false,
		isInternetVisible: false,
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
	}
}

const pkgA = savedPackage('pkg-a', '00000000-0000-4000-8000-00000000000a')
const pkgB = savedPackage('pkg-b', '00000000-0000-4000-8000-00000000000b')

function grants(
	entries: Array<[string, Array<OrgPermission>]>,
): Map<string, Set<OrgPermission>> {
	return new Map(
		entries.map(([packageId, permissions]) => [
			`package:${packageId}`,
			new Set(permissions),
		]),
	)
}

function access(
	overrides: Partial<Authorize.EffectivePermissions> = {},
): Authorize.EffectivePermissions {
	return {
		orgId,
		permissions: new Set(),
		isOwner: false,
		resourcePermissions: new Map(),
		credentialScopes: null,
		...overrides,
	}
}

const principals = {
	owner: access({
		isOwner: true,
		resourcePermissions: grants([[pkgB.id, ['package:read']]]),
	}),
	orgWideReader: access({
		permissions: new Set<OrgPermission>(['package:read', 'search:read']),
	}),
	profileGrantedPkgA: access({
		isOwner: true,
		resourcePermissions: grants([
			[pkgA.id, ['package:read']],
			[pkgB.id, ['package:read']],
		]),
		profileChain: {
			inactive: null,
			layers: [
				{
					id: 'prf_1',
					name: 'Profile',
					self: true,
					orgPermissions: new Set<OrgPermission>(['search:read']),
					resourcePermissions: grants([[pkgA.id, ['package:read']]]),
				},
			],
		},
	}),
	memberGrantedPkgA: access({
		resourcePermissions: grants([[pkgA.id, ['package:read']]]),
	}),
	tokenWithoutPackageRead: access({
		isOwner: true,
		credentialScopes: new Set<OrgPermission>(['search:read']),
	}),
	executeOnlyPkgB: access({
		resourcePermissions: grants([
			[pkgA.id, ['package:read']],
			[pkgB.id, ['package:execute']],
		]),
	}),
}

function createAgent() {
	const callerContext = createMcpCallerContext({
		source: { kind: 'mcp-oauth' },
		baseUrl: 'https://kody.example',
		user: {
			userId: personIdFromStored('user-1'),
			email: 'user-1@example.com',
			displayName: 'User',
		},
		orgBinding: { org: { id: orgId, slug: 'acme' }, role: 'owner' },
	})
	return {
		getEnv: () => ({ APP_DB: {} }) as Env,
		getCallerContext: () => callerContext,
	} as unknown as McpRegistrationAgent
}

function identity(query: string, agent = createAgent()) {
	return resolvePackageIdentitySearch({
		db: {} as D1Database,
		env: { APP_DB: {} } as Env,
		userId: orgId,
		query,
		baseUrl: 'https://kody.example',
		username: 'acme',
		includeHiddenPackages: false,
		request: agent.getCallerContext().request,
	})
}

beforeEach(() => {
	mocks.access = null
	mocks.packages = new Map([
		[pkgA.kodyId, pkgA],
		[pkgB.kodyId, pkgB],
	])
	mocks.computeEffectivePermissions.mockReset()
	mocks.computeEffectivePermissions.mockImplementation(async () => {
		if (!mocks.access) throw new Error('no access fixture')
		return mocks.access
	})
	mocks.loadPackageSourceBySourceId.mockReset()
	mocks.loadPackageSourceBySourceId.mockResolvedValue({
		manifest: {
			name: '@acme/pkg',
			exports: { '.': './index.ts' },
			kody: { id: 'pkg' },
		},
		files: { 'index.ts': 'export default () => 1' },
		source: { published_commit: 'commit-1' },
	})
})

test('exact package identity search hides packages the caller cannot see', async () => {
	mocks.access = principals.profileGrantedPkgA
	for (const query of ['@acme/pkg-b', pkgB.id]) {
		await expect(identity(query)).resolves.toEqual({
			recognized: true,
			match: null,
		})
	}
	// A bare slug is not authoritative: it falls through to ranked search,
	// same as a package that does not exist.
	await expect(identity('pkg-b')).resolves.toEqual({ recognized: false })
	await expect(identity('pkg-missing')).resolves.toEqual({ recognized: false })
	await expect(identity('@acme/pkg-a')).resolves.toMatchObject({
		recognized: true,
		match: { kodyId: 'pkg-a' },
	})

	mocks.access = principals.owner
	await expect(identity('@acme/pkg-b')).resolves.toMatchObject({
		recognized: true,
		match: { kodyId: 'pkg-b', description: 'pkg-b package' },
	})
})
