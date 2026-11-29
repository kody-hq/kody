import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, expect, test, vi } from 'vitest'
import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'
import {
	followOrgTarget,
	unfollowOrgTarget,
	loadPackageFollowState,
	followOperationStatus,
} from '#app/follows-web.ts'
import { resourceGrantKey } from '#worker/authorization/access-compile.ts'
import type { EffectivePermissions } from '#worker/authorization/authorize.ts'
import { ensureFollowTables, getFollowByTarget } from '#worker/follow/repo.ts'
import { consumeFollowCreateSlot } from '#worker/follow/service.ts'
import { followCreateMaxPerHour } from '#worker/follow/types.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'

const mocks = vi.hoisted(() => ({
	getOrgBySlug: vi.fn(),
	getSavedPackageByName: vi.fn(),
	getSavedPackageByIdInAnyOrg: vi.fn(),
	getUserRepoByName: vi.fn(),
	loadFollowTargetPermissions: vi.fn(),
	listOrgsForPerson: vi.fn(),
}))

vi.mock('#worker/orgs/repo.ts', async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>
	return {
		...actual,
		getOrgBySlug: mocks.getOrgBySlug,
		listOrgsForPerson: mocks.listOrgsForPerson,
	}
})

vi.mock('#worker/package-registry/repo.ts', async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>
	return {
		...actual,
		getSavedPackageByName: mocks.getSavedPackageByName,
		getSavedPackageByIdInAnyOrg: mocks.getSavedPackageByIdInAnyOrg,
	}
})

vi.mock('#worker/repo/user-repos.ts', async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>
	return { ...actual, getUserRepoByName: mocks.getUserRepoByName }
})

vi.mock('#worker/follow/access.ts', async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>
	return {
		...actual,
		loadFollowTargetPermissions: mocks.loadFollowTargetPermissions,
	}
})

const ownerId = ownerIdFromStored('org-ada')
const personId = 'person-jane'

function access(
	packagePermissions: Array<OrgPermission>,
): EffectivePermissions {
	return {
		orgId: ownerId,
		permissions: new Set<OrgPermission>(),
		isOwner: false,
		resourcePermissions: new Map([
			[
				resourceGrantKey('package', 'pkg-notes'),
				new Set<OrgPermission>(packagePermissions),
			],
		]),
		credentialScopes: null,
	}
}

const user = {
	mcpUser: { userId: personId, personalOrgId: personId },
} as unknown as AuthenticatedAppUser

async function setup(input: { isPrivate?: boolean } = {}) {
	const db = createD1FromSqlite(new DatabaseSync(':memory:'))
	await runEdge(ensureFollowTables(db))
	mocks.getOrgBySlug.mockReturnValue(
		Effect.succeed({ id: ownerId, slug: 'ada' }),
	)
	mocks.getSavedPackageByName.mockReturnValue(
		Effect.succeed({
			userId: ownerId,
			id: 'pkg-notes',
			name: '@ada/notes',
			isPrivate: input.isPrivate ?? false,
		}),
	)
	mocks.getUserRepoByName.mockReturnValue(Effect.succeed(null))
	return { db, env: { APP_DB: db } as Env }
}

beforeEach(() => {
	vi.clearAllMocks()
})

test('loadPackageFollowState hides private targets the viewer can only run', async () => {
	const { env } = await setup({ isPrivate: true })
	mocks.loadFollowTargetPermissions.mockReturnValue(
		Effect.succeed(access(['package:execute'])),
	)
	mocks.listOrgsForPerson.mockReturnValue(Effect.succeed([]))
	expect(
		await runEdge(
			loadPackageFollowState({
				env,
				user,
				username: 'ada',
				kodyId: 'notes',
				kind: 'package',
			}),
		),
	).toBeNull()
})

test('named follow operations follows with chosen events, explains push gating, and unfollows', async () => {
	const { db, env } = await setup()
	mocks.loadFollowTargetPermissions.mockReturnValue(
		Effect.succeed(access(['package:execute'])),
	)
	const org = { id: 'org-team' }

	const gated = await runEdge(
		followOrgTarget({
			env,
			user,
			org,
			name: '@ada/notes',
			kind: 'package',
			events: ['pushed'],
		}),
	)
	expect(gated).toMatchObject({ ok: false, code: 'invalid' })
	expect(gated.ok ? '' : gated.error).toMatch(/run-only access does not/)

	const followed = await runEdge(
		followOrgTarget({
			env,
			user,
			org,
			name: '@ada/notes',
			kind: 'package',
			events: ['published'],
		}),
	)
	expect(followed).toMatchObject({
		ok: true,
		name: '@ada/notes',
		follow: { status: 'active', events: ['published'] },
	})

	const record = await runEdge(
		getFollowByTarget(db, {
			followerOrgId: 'org-team',
			targetKind: 'package',
			targetId: 'pkg-notes',
		}),
	)
	expect(record).not.toBeNull()
	const otherOrg = await runEdge(
		unfollowOrgTarget({
			env,
			user,
			org: { id: 'org-other' },
			id: record!.id,
		}),
	)
	expect(otherOrg).toMatchObject({ ok: false, code: 'not_found' })

	expect(
		await runEdge(
			unfollowOrgTarget({
				env,
				user,
				org,
				id: record!.id,
			}),
		),
	).toMatchObject({ ok: true, follow: null })
	expect(
		await runEdge(
			getFollowByTarget(db, {
				followerOrgId: 'org-team',
				targetKind: 'package',
				targetId: 'pkg-notes',
			}),
		),
	).toBeNull()
})

test('named follow operations reports the hourly new-follow limit', async () => {
	const { env, db } = await setup()
	mocks.loadFollowTargetPermissions.mockReturnValue(
		Effect.succeed(access(['package:read'])),
	)
	for (let index = 0; index < followCreateMaxPerHour; index += 1) {
		await runEdge(consumeFollowCreateSlot(db, 'org-busy'))
	}
	const payload = await runEdge(
		followOrgTarget({
			env,
			user,
			org: { id: 'org-busy' },
			name: '@ada/notes',
			kind: 'package',
		}),
	)
	expect(payload).toMatchObject({ ok: false, code: 'rate_limited' })
	expect(followOperationStatus(payload)).toBe(429)
})
